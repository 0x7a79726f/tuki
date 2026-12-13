//! Native byte sources and sinks behind `ReadableStream` and `WritableStream` objects.
//!
//! Extensions that produce or consume bytes in Rust, such as Blob, filesystem, or HTTP body
//! implementations, wrap their resources in [`ByteSource`] or [`ByteSink`] and pass the handle
//! that [`readable_handle`] or [`writable_handle`] returns to `tuki:streams/private`. The
//! JavaScript stream keeps every observable semantic of a Web stream. Reads that the source can
//! satisfy immediately complete without a Tokio task, and piping one native stream into
//! another moves `Bytes` between them without running JavaScript for each chunk.
//!
//! Handles own their resources. JavaScript memory is never borrowed across an await point:
//! asynchronous reads only wait for readiness and leave the bytes in Rust until the next
//! synchronous read copies them into JavaScript.

use std::{
    future::poll_fn,
    io,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    task::{Context, Poll, Waker},
};

/// The chunk type of native sources and sinks.
pub use bytes::Bytes;
use tokio::sync::Notify;
use tuki_core::{
    bytes::with_bytes_mut,
    op, ops,
    values::{Ctx, Error, IntoJs, NativeObject, Result, Uint8Array, Value},
};

/// The largest chunk a native read or pipe step requests when the reader has no buffer.
pub const DEFAULT_CHUNK_SIZE: usize = 64 * 1024;

/// A producer of bytes for a readable byte stream.
pub trait ByteSource: Send + 'static {
    /// Poll for the next chunk. `max` is a hint for the largest useful chunk. Longer chunks are
    /// split, and empty chunks are skipped. `Ok(None)` ends the stream.
    fn poll_read(&mut self, cx: &mut Context<'_>, max: usize) -> Poll<io::Result<Option<Bytes>>>;

    /// The stream was cancelled. The source is dropped afterwards.
    fn cancel(&mut self) {}
}

/// A consumer of bytes for a writable stream.
pub trait ByteSink: Send + 'static {
    /// Write from `chunk`, advancing it past the bytes written. The write completes when
    /// `chunk` is empty, so a sink may consume it over several calls.
    fn poll_write(&mut self, cx: &mut Context<'_>, chunk: &mut Bytes) -> Poll<io::Result<()>>;

    /// Flush and close the sink after the last write.
    fn poll_close(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>>;

    /// The stream was aborted. The sink is dropped afterwards.
    fn abort(&mut self) {}
}

/// An in-memory source over a list of shared chunks. Blob streams use it.
pub struct ChunksSource {
    chunks: std::collections::VecDeque<Bytes>,
}

impl ChunksSource {
    pub fn new(chunks: impl IntoIterator<Item = Bytes>) -> Self {
        Self {
            chunks: chunks
                .into_iter()
                .filter(|chunk| !chunk.is_empty())
                .collect(),
        }
    }
}

impl ByteSource for ChunksSource {
    fn poll_read(&mut self, _: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
        Poll::Ready(Ok(self.chunks.pop_front()))
    }
}

/// The outcome of one read attempt.
enum Read {
    Chunk(Bytes),
    End,
    Failed(String),
    Pending,
}

struct SourceState {
    /// `None` once the stream ended or was cancelled.
    source: Option<Box<dyn ByteSource>>,
    /// Bytes of a chunk that was longer than the reader asked for.
    leftover: Bytes,
    /// The result an asynchronous readiness wait already took from the source.
    ready: Option<io::Result<Option<Bytes>>>,
}

/// A native source shared by its JavaScript handle and the Tokio tasks that wait on it.
pub struct NativeSource {
    state: Mutex<SourceState>,
    cancelled: Notify,
}

impl NativeSource {
    fn new(source: Box<dyn ByteSource>) -> Self {
        Self {
            state: Mutex::new(SourceState {
                source: Some(source),
                leftover: Bytes::new(),
                ready: None,
            }),
            cancelled: Notify::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, SourceState> {
        // A panic while the lock was held cannot leave the state inconsistent: every field
        // is replaced as a whole.
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Take a chunk of at most `max` bytes that is already available, polling the source
    /// with `cx`.
    fn poll_chunk(&self, cx: &mut Context<'_>, max: usize) -> Read {
        let max = max.max(1);
        let mut state = self.lock();

        loop {
            if !state.leftover.is_empty() {
                let length = state.leftover.len().min(max);

                return Read::Chunk(state.leftover.split_to(length));
            }

            let result = match state.ready.take() {
                Some(result) => result,
                None => {
                    let Some(source) = state.source.as_mut() else {
                        return Read::End;
                    };

                    match source.poll_read(cx, max) {
                        Poll::Ready(result) => result,
                        Poll::Pending => return Read::Pending,
                    }
                }
            };

            match result {
                Ok(Some(chunk)) if chunk.is_empty() => {}
                Ok(Some(mut chunk)) => {
                    if chunk.len() > max {
                        state.leftover = chunk.split_off(max);
                    }

                    return Read::Chunk(chunk);
                }
                Ok(None) => {
                    state.source = None;

                    return Read::End;
                }
                Err(error) => {
                    state.source = None;

                    return Read::Failed(error.to_string());
                }
            }
        }
    }

    /// Wait until a read can complete without blocking, keeping its result for the next
    /// read. Cancellation also ends the wait.
    async fn wait_ready(self: Arc<Self>, max: usize) {
        let readiness = poll_fn(|cx| {
            let mut state = self.lock();

            if !state.leftover.is_empty() || state.ready.is_some() {
                return Poll::Ready(());
            }

            let Some(source) = state.source.as_mut() else {
                return Poll::Ready(());
            };

            match source.poll_read(cx, max.max(1)) {
                Poll::Ready(result) => {
                    state.ready = Some(result);

                    Poll::Ready(())
                }
                Poll::Pending => Poll::Pending,
            }
        });

        tokio::select! {
            () = readiness => {}
            () = self.cancelled.notified() => {}
        }
    }

    fn cancel(&self) {
        let source = {
            let mut state = self.lock();

            state.leftover = Bytes::new();
            state.ready = None;
            state.source.take()
        };

        if let Some(mut source) = source {
            source.cancel();
        }

        self.cancelled.notify_one();
    }
}

struct SinkState {
    /// `None` once the sink was closed or aborted.
    sink: Option<Box<dyn ByteSink>>,
    /// The part of the current write that the sink has not consumed.
    pending: Bytes,
}

/// A native sink shared by its JavaScript handle and the Tokio tasks that write to it.
pub struct NativeSink {
    state: Mutex<SinkState>,
    aborted: Notify,
}

impl NativeSink {
    fn new(sink: Box<dyn ByteSink>) -> Self {
        Self {
            state: Mutex::new(SinkState {
                sink: Some(sink),
                pending: Bytes::new(),
            }),
            aborted: Notify::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, SinkState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Continue writing the pending bytes.
    fn poll_pending(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let mut state = self.lock();
        let SinkState { sink, pending } = &mut *state;
        let Some(sink) = sink.as_mut() else {
            return Poll::Ready(Err(io::Error::other("The sink is closed")));
        };

        while !pending.is_empty() {
            match sink.poll_write(cx, pending) {
                Poll::Ready(Ok(())) => {}
                other => return other,
            }
        }

        Poll::Ready(Ok(()))
    }

    fn poll_close(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let mut state = self.lock();
        let Some(sink) = state.sink.as_mut() else {
            return Poll::Ready(Err(io::Error::other("The sink is closed")));
        };
        let result = sink.poll_close(cx);

        if result.is_ready() {
            state.sink = None;
        }

        result
    }

    async fn write_pending(self: Arc<Self>) -> std::result::Result<(), String> {
        let write = poll_fn(|cx| self.poll_pending(cx));

        tokio::select! {
            result = write => result.map_err(|error| error.to_string()),
            () = self.aborted.notified() => Err("The sink was aborted".into()),
        }
    }

    async fn close(self: Arc<Self>) -> std::result::Result<(), String> {
        let close = poll_fn(|cx| self.poll_close(cx));

        tokio::select! {
            result = close => result.map_err(|error| error.to_string()),
            () = self.aborted.notified() => Err("The sink was aborted".into()),
        }
    }

    fn abort(&self) {
        let sink = {
            let mut state = self.lock();

            state.pending = Bytes::new();
            state.sink.take()
        };

        if let Some(mut sink) = sink {
            sink.abort();
        }

        self.aborted.notify_one();
    }
}

/// The JavaScript handle of a native source.
pub type ReadableHandle = Arc<NativeSource>;

/// The JavaScript handle of a native sink.
pub type WritableHandle = Arc<NativeSink>;

/// Create the handle that `createNativeReadableStream()` in `tuki:streams/private` accepts.
pub fn readable_handle<'js>(ctx: Ctx<'js>, source: impl ByteSource) -> Result<Value<'js>> {
    let handle: ReadableHandle = Arc::new(NativeSource::new(Box::new(source)));

    Ok(NativeObject::new(ctx, handle)?.as_value())
}

/// Create the handle that `createNativeWritableStream()` in `tuki:streams/private` accepts.
pub fn writable_handle<'js>(ctx: Ctx<'js>, sink: impl ByteSink) -> Result<Value<'js>> {
    let handle: WritableHandle = Arc::new(NativeSink::new(Box::new(sink)));

    Ok(NativeObject::new(ctx, handle)?.as_value())
}

fn source_of(handle: &NativeObject<'_, ReadableHandle>) -> Result<ReadableHandle> {
    Ok(Arc::clone(&*handle.borrow()?))
}

fn sink_of(handle: &NativeObject<'_, WritableHandle>) -> Result<WritableHandle> {
    Ok(Arc::clone(&*handle.borrow()?))
}

fn read_now(source: &NativeSource, max: usize) -> Read {
    source.poll_chunk(&mut Context::from_waker(Waker::noop()), max)
}

fn wait_for<'js>(ctx: Ctx<'js>, source: ReadableHandle, max: usize) -> Result<Value<'js>> {
    let promise = ops::spawn(ctx, async move {
        source.wait_ready(max).await;

        Ok::<(), String>(())
    })?;

    Ok(promise.as_value())
}

/// Read a chunk of at most `max` bytes. Returns a new `Uint8Array`, null at the end, or a
/// promise that settles when calling again will not block.
#[op]
pub fn native_source_read<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, ReadableHandle>,
    max: f64,
) -> Result<Value<'js>> {
    let source = source_of(&handle)?;
    let max = max as usize;

    match read_now(&source, max) {
        Read::Chunk(chunk) => Ok(Uint8Array::new(ctx, &chunk)?.as_value()),
        Read::End => Ok(ctx.null()),
        Read::Failed(message) => Err(Error::type_error(message)),
        Read::Pending => wait_for(ctx, source, max),
    }
}

/// Read into `view`. Returns the number of bytes written, null at the end, or a promise that
/// settles when calling again will not block.
#[op]
pub fn native_source_read_into<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, ReadableHandle>,
    view: Uint8Array<'js>,
) -> Result<Value<'js>> {
    let source = source_of(&handle)?;
    let capacity = view.byte_length()?;

    // Pull-into views are never empty, but a detached one reports no bytes. Reading would
    // take a chunk that does not fit.
    if capacity == 0 {
        return Ok(ctx.number(0.0));
    }

    match read_now(&source, capacity) {
        Read::Chunk(chunk) => {
            // SAFETY: The streams implementation passes a view of a buffer that it owns
            // and that is not shared. Only this copy runs while the bytes are borrowed.
            unsafe {
                with_bytes_mut(&view, |bytes| bytes[..chunk.len()].copy_from_slice(&chunk))?;
            }

            Ok(ctx.number(chunk.len() as f64))
        }
        Read::End => Ok(ctx.null()),
        Read::Failed(message) => Err(Error::type_error(message)),
        Read::Pending => wait_for(ctx, source, capacity),
    }
}

#[op]
pub fn native_source_cancel(handle: NativeObject<'_, ReadableHandle>) -> Result<()> {
    source_of(&handle)?.cancel();

    Ok(())
}

/// Write a copy of `chunk`. Returns undefined when the sink accepted every byte, or a
/// promise that settles when the write completes.
#[op]
pub fn native_sink_write<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, WritableHandle>,
    chunk: tuki_core::bytes::Bytes,
) -> Result<Value<'js>> {
    let sink = sink_of(&handle)?;

    sink.lock().pending = Bytes::from(chunk.0);

    match sink.poll_pending(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(Ok(())) => Ok(ctx.undefined()),
        Poll::Ready(Err(error)) => Err(Error::type_error(error.to_string())),
        Poll::Pending => Ok(ops::spawn(ctx, sink.write_pending())?.as_value()),
    }
}

/// Close the sink. Returns undefined when it closed immediately, or a promise.
#[op]
pub fn native_sink_close<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, WritableHandle>,
) -> Result<Value<'js>> {
    let sink = sink_of(&handle)?;

    match sink.poll_close(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(Ok(())) => Ok(ctx.undefined()),
        Poll::Ready(Err(error)) => Err(Error::type_error(error.to_string())),
        Poll::Pending => Ok(ops::spawn(ctx, sink.close())?.as_value()),
    }
}

#[op]
pub fn native_sink_abort(handle: NativeObject<'_, WritableHandle>) -> Result<()> {
    sink_of(&handle)?.abort();

    Ok(())
}

/// Stops a native pipe between two chunks.
pub struct PipeControl {
    stopped: AtomicBool,
    notify: Notify,
}

#[op]
pub fn native_pipe_control<'js>(ctx: Ctx<'js>) -> Result<NativeObject<'js, Arc<PipeControl>>> {
    NativeObject::new(
        ctx,
        Arc::new(PipeControl {
            stopped: AtomicBool::new(false),
            notify: Notify::new(),
        }),
    )
}

#[op]
pub fn native_pipe_stop(control: NativeObject<'_, Arc<PipeControl>>) -> Result<()> {
    let control = control.borrow()?;

    control.stopped.store(true, Ordering::Release);
    control.notify.notify_one();

    Ok(())
}

/// How a native pipe ended. The JavaScript pipe algorithm finishes the streams afterwards.
pub enum PipeOutcome {
    /// The source ended. The sink is still open.
    Done,
    SourceFailed(String),
    SinkFailed(String),
    /// The pipe was stopped. Every chunk it read was written.
    Stopped,
}

impl<'js> IntoJs<'js> for PipeOutcome {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let (kind, message) = match self {
            Self::Done => ("done", None),
            Self::SourceFailed(message) => ("source", Some(message)),
            Self::SinkFailed(message) => ("sink", Some(message)),
            Self::Stopped => ("stopped", None),
        };

        vec![Some(kind.to_owned()), message].into_js(ctx)
    }
}

async fn pipe(
    source: ReadableHandle,
    sink: WritableHandle,
    control: Arc<PipeControl>,
) -> PipeOutcome {
    loop {
        if control.stopped.load(Ordering::Acquire) {
            return PipeOutcome::Stopped;
        }

        let read = poll_fn(|cx| match source.poll_chunk(cx, usize::MAX) {
            Read::Pending => Poll::Pending,
            other => Poll::Ready(other),
        });
        let read = tokio::select! {
            read = read => read,
            () = control.notify.notified() => return PipeOutcome::Stopped,
        };

        match read {
            Read::Chunk(chunk) => {
                sink.lock().pending = chunk;

                // A chunk that was read is always written, even when the pipe is stopped.
                if let Err(error) = sink.clone().write_pending().await {
                    return PipeOutcome::SinkFailed(error);
                }
            }
            Read::End => return PipeOutcome::Done,
            Read::Failed(message) => return PipeOutcome::SourceFailed(message),
            Read::Pending => {}
        }
    }
}

/// Move bytes from `source` to `sink` until the source ends, either fails, or `control` is
/// stopped. Neither end is closed, cancelled, or aborted here.
#[op]
pub fn native_pipe<'js>(
    ctx: Ctx<'js>,
    source: NativeObject<'js, ReadableHandle>,
    sink: NativeObject<'js, WritableHandle>,
    control: NativeObject<'js, Arc<PipeControl>>,
) -> Result<Value<'js>> {
    let source = source_of(&source)?;
    let sink = sink_of(&sink)?;
    let control = Arc::clone(&*control.borrow()?);
    let promise = ops::spawn(ctx, async move {
        Ok::<_, String>(pipe(source, sink, control).await)
    })?;

    Ok(promise.as_value())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Slow {
        chunks: Vec<&'static [u8]>,
        ready: bool,
    }

    impl ByteSource for Slow {
        fn poll_read(&mut self, cx: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
            // Every other poll is pending, to exercise the readiness path.
            self.ready = !self.ready;

            if !self.ready {
                cx.waker().wake_by_ref();

                return Poll::Pending;
            }

            Poll::Ready(Ok(self.chunks.pop().map(Bytes::from_static)))
        }
    }

    #[test]
    fn long_chunks_are_split_and_keep_their_remainder() {
        let source =
            NativeSource::new(Box::new(ChunksSource::new([Bytes::from_static(b"abcdef")])));
        let mut read = Vec::new();

        loop {
            match read_now(&source, 4) {
                Read::Chunk(chunk) => read.push(chunk),
                Read::End => break,
                _ => panic!("unexpected read"),
            }
        }

        assert_eq!(read, [&b"abcd"[..], &b"ef"[..]]);
    }

    #[tokio::test]
    async fn readiness_waits_keep_the_result_for_the_next_read() {
        let source = Arc::new(NativeSource::new(Box::new(Slow {
            chunks: vec![b"second", b"first"],
            ready: true,
        })));

        assert!(matches!(read_now(&source, 64), Read::Pending));

        source.clone().wait_ready(64).await;

        assert!(matches!(read_now(&source, 64), Read::Chunk(chunk) if chunk == "first"[..]));
    }

    #[tokio::test]
    async fn cancellation_ends_a_pending_wait() {
        struct Never;

        impl ByteSource for Never {
            fn poll_read(
                &mut self,
                _: &mut Context<'_>,
                _: usize,
            ) -> Poll<io::Result<Option<Bytes>>> {
                Poll::Pending
            }
        }

        let source = Arc::new(NativeSource::new(Box::new(Never)));
        let wait = tokio::spawn(source.clone().wait_ready(1));

        source.cancel();
        wait.await.unwrap();

        assert!(matches!(read_now(&source, 1), Read::End));
    }
}
