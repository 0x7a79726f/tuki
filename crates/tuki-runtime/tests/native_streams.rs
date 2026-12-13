#![cfg(all(feature = "streams", feature = "encoding", feature = "timers"))]

//! Embedding contracts of native-backed streams: Rust byte sources and sinks behind
//! `ReadableStream` and `WritableStream` objects, native piping, and resource release.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }

    const decoder = new TextDecoder();

    async function readText(stream) {
        let text = '';

        for await (const chunk of stream) {
            assert(chunk instanceof Uint8Array, 'chunk type');
            text += decoder.decode(chunk);
        }

        return text;
    }
"#;

/// What the probe sources and sinks observed, shared with the test.
#[derive(Clone, Default)]
struct Record {
    written: Arc<Mutex<Vec<u8>>>,
    events: Arc<Mutex<Vec<&'static str>>>,
}

impl Record {
    fn event(&self, event: &'static str) {
        self.events.lock().unwrap().push(event);
    }

    fn events(&self) -> Vec<&'static str> {
        self.events.lock().unwrap().clone()
    }

    fn written(&self) -> String {
        String::from_utf8(self.written.lock().unwrap().clone()).unwrap()
    }
}

mod probe {
    use std::{
        collections::VecDeque,
        io,
        pin::Pin,
        task::{Context, Poll},
        time::Duration,
    };

    use tokio::time::{Sleep, sleep};
    use tuki_core::{
        extension, op, state,
        values::{Ctx, Result, Value},
    };
    use tuki_streams::native::{
        ByteSink, ByteSource, Bytes, ChunksSource, readable_handle, writable_handle,
    };

    use super::Record;

    fn record(ctx: Ctx<'_>) -> Result<Record> {
        state::with_state(ctx, |state| Ok(state.get::<Record>()?.clone()))
    }

    fn chunks(strings: Vec<String>) -> VecDeque<Bytes> {
        strings.into_iter().map(Bytes::from).collect()
    }

    /// Waits before every chunk, so each read takes the asynchronous path.
    struct DelayedSource {
        chunks: VecDeque<Bytes>,
        delay: Option<Pin<Box<Sleep>>>,
        record: Record,
    }

    impl ByteSource for DelayedSource {
        fn poll_read(&mut self, cx: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
            let delay = self
                .delay
                .get_or_insert_with(|| Box::pin(sleep(Duration::from_millis(1))));

            if delay.as_mut().poll(cx).is_pending() {
                return Poll::Pending;
            }

            self.delay = None;

            Poll::Ready(Ok(self.chunks.pop_front()))
        }

        fn cancel(&mut self) {
            self.record.event("source cancelled");
        }
    }

    impl Drop for DelayedSource {
        fn drop(&mut self) {
            self.record.event("source dropped");
        }
    }

    struct FailingSource {
        started: bool,
    }

    impl ByteSource for FailingSource {
        fn poll_read(&mut self, _: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
            if self.started {
                return Poll::Ready(Err(io::Error::other("source failed")));
            }

            self.started = true;

            Poll::Ready(Ok(Some(Bytes::from_static(b"first"))))
        }
    }

    struct RecordingSink {
        delay: Option<Pin<Box<Sleep>>>,
        delayed: bool,
        record: Record,
    }

    impl ByteSink for RecordingSink {
        fn poll_write(&mut self, cx: &mut Context<'_>, chunk: &mut Bytes) -> Poll<io::Result<()>> {
            if self.delayed {
                let delay = self
                    .delay
                    .get_or_insert_with(|| Box::pin(sleep(Duration::from_millis(1))));

                if delay.as_mut().poll(cx).is_pending() {
                    return Poll::Pending;
                }

                self.delay = None;
            }

            // Consume a few bytes at a time, so writes span several polls.
            let length = chunk.len().min(3);

            self.record
                .written
                .lock()
                .unwrap()
                .extend_from_slice(&chunk.split_to(length));

            Poll::Ready(Ok(()))
        }

        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            self.record.event("sink closed");

            Poll::Ready(Ok(()))
        }

        fn abort(&mut self) {
            self.record.event("sink aborted");
        }
    }

    impl Drop for RecordingSink {
        fn drop(&mut self) {
            self.record.event("sink dropped");
        }
    }

    #[op]
    fn chunk_source<'js>(ctx: Ctx<'js>, strings: Vec<String>) -> Result<Value<'js>> {
        readable_handle(ctx, ChunksSource::new(chunks(strings)))
    }

    #[op]
    fn delayed_source<'js>(ctx: Ctx<'js>, strings: Vec<String>) -> Result<Value<'js>> {
        let source = DelayedSource {
            chunks: chunks(strings),
            delay: None,
            record: record(ctx)?,
        };

        readable_handle(ctx, source)
    }

    #[op]
    fn failing_source<'js>(ctx: Ctx<'js>) -> Result<Value<'js>> {
        readable_handle(ctx, FailingSource { started: false })
    }

    #[op]
    fn recording_sink<'js>(ctx: Ctx<'js>, delayed: bool) -> Result<Value<'js>> {
        let sink = RecordingSink {
            delay: None,
            delayed,
            record: record(ctx)?,
        };

        writable_handle(ctx, sink)
    }

    extension! {
        name = "native-streams-probe",
        dependencies = ["streams"],
        ops = [chunk_source, delayed_source, failing_source, recording_sink],
        modules = {
            tuki {
                Private "native-streams-probe/bootstrap" =>
                    js("fixtures/embedding/streams/probe.js"),
            }
        },
        bootstrap = ["tuki:native-streams-probe/bootstrap"],
    }
}

fn runtime(record: &Record) -> Tuki {
    // The probe stands in for a trusted extension such as Blob, so the embedder grants it
    // the private streams module.
    let mut streams = tuki_streams::init();

    streams.grants = &["native-streams-probe"];

    Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_events::init())
        .extension(tuki_encoding::init())
        .extension(tuki_timers::init())
        .extension(streams)
        .extension(probe::init())
        .state(record.clone())
        .build()
        .unwrap()
}

async fn execute(runtime: &mut Tuki, source: &str) {
    tokio::time::timeout(
        Duration::from_secs(5),
        runtime.execute_main(&format!("{ASSERT}\n{source}"), None),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn native_sources_read_immediately_and_asynchronously() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        assert(await readText(nativeStreams.chunks(['ab', '', 'cd'])) === 'abcd', 'sync');
        assert(await readText(nativeStreams.delayed(['ef', 'gh'])) === 'efgh', 'async');

        const reader = nativeStreams.delayed(['0123456789']).getReader({ mode: 'byob' });
        const first = await reader.read(new Uint8Array(4));
        const second = await reader.read(new Uint8Array(16));
        const end = await reader.read(new Uint8Array(1));

        assert(decoder.decode(first.value) === '0123', 'first BYOB read');
        assert(decoder.decode(second.value) === '456789', 'leftover BYOB read');
        assert(end.done && end.value.byteLength === 0, 'BYOB end');
        "#,
    )
    .await;
}

#[tokio::test]
async fn source_errors_error_the_stream() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        const reader = nativeStreams.failing().getReader();

        assert(decoder.decode((await reader.read()).value) === 'first', 'first chunk');

        let error;

        try {
            await reader.read();
        } catch (caught) {
            error = caught;
        }

        assert(error instanceof TypeError && error.message === 'source failed', 'error');
        "#,
    )
    .await;
}

#[tokio::test]
async fn cancelling_a_pending_read_releases_the_source() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        const reader = nativeStreams.delayed(['never read']).getReader();
        const read = reader.read();

        await reader.cancel('stop');

        const result = await read;

        assert(result.done, 'the pending read ends');
        "#,
    )
    .await;

    assert_eq!(record.events(), ["source cancelled", "source dropped"]);
}

#[tokio::test]
async fn native_writable_streams_write_close_and_abort() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        const writer = nativeStreams.sink(true).getWriter();

        await writer.write(new TextEncoder().encode('hello '));
        await writer.write(new DataView(new TextEncoder().encode('world').buffer));
        await writer.close();

        let error;

        try {
            await nativeStreams.sink(false).getWriter().write('not bytes');
        } catch (caught) {
            error = caught;
        }

        assert(error instanceof TypeError, 'non-buffer chunks are rejected');

        await nativeStreams.sink(true).abort('stop');
        "#,
    )
    .await;

    assert_eq!(record.written(), "hello world");

    let events = record.events();

    assert!(
        events.starts_with(&["sink closed", "sink dropped"]),
        "{events:?}"
    );
    assert!(events.contains(&"sink aborted"), "{events:?}");
}

#[tokio::test]
async fn native_pipes_move_bytes_and_close_the_destination() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        const source = nativeStreams.delayed(['native ', 'to ', 'native']);

        await source.pipeTo(nativeStreams.sink(true));

        assert(source.locked === false, 'source released');
        "#,
    )
    .await;

    assert_eq!(record.written(), "native to native");
    assert!(record.events().contains(&"sink closed"));
}

#[tokio::test]
async fn aborting_a_native_pipe_cancels_the_source_and_aborts_the_sink() {
    let record = Record::default();

    execute(
        &mut runtime(&record),
        r#"
        const controller = new AbortController();
        const source = nativeStreams.delayed(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
        const piping = source.pipeTo(nativeStreams.sink(true), { signal: controller.signal });

        await new Promise((resolve) => setTimeout(resolve, 0));
        controller.abort(new Error('stop'));

        let error;

        try {
            await piping;
        } catch (caught) {
            error = caught;
        }

        assert(error?.message === 'stop', 'abort reason');
        "#,
    )
    .await;

    let events = record.events();

    assert!(events.contains(&"sink aborted"), "{events:?}");
    assert!(events.contains(&"source cancelled"), "{events:?}");
    assert!(record.written().len() < 8, "the pipe stopped early");
}

#[tokio::test]
async fn native_resources_are_released_with_the_runtime() {
    let record = Record::default();

    {
        let mut runtime = runtime(&record);

        execute(
            &mut runtime,
            r#"
            globalThis.unread = nativeStreams.delayed(['kept']);
            globalThis.pending = globalThis.unread.getReader().read();
            "#,
        )
        .await;
    }

    assert_eq!(record.events(), ["source dropped"]);
}
