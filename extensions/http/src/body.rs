//! Request and response adapters for the native Web Streams infrastructure.
use hyper::body::{Body, Frame, Incoming, SizeHint};
use std::{
    io,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    task::{Context, Poll},
};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::PollSender;
use tuki_streams::native::{ByteSink, ByteSource, Bytes};

pub struct IncomingSource(pub Incoming);

impl ByteSource for IncomingSource {
    fn poll_read(&mut self, cx: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
        loop {
            match Pin::new(&mut self.0).poll_frame(cx) {
                Poll::Ready(Some(Ok(frame))) => {
                    if let Ok(bytes) = frame.into_data() {
                        return Poll::Ready(Ok(Some(bytes)));
                    }
                }
                Poll::Ready(Some(Err(error))) => return Poll::Ready(Err(io::Error::other(error))),
                Poll::Ready(None) => return Poll::Ready(Ok(None)),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

/// Kept alive from dispatch until Hyper finishes or drops the response.
pub struct RequestLifetime {
    pending: Arc<AtomicUsize>,
    done: watch::Sender<Option<bool>>,
    completed: bool,
}

impl RequestLifetime {
    pub fn new(pending: Arc<AtomicUsize>) -> (Self, watch::Receiver<Option<bool>>) {
        let (done, rx) = watch::channel(None);
        pending.fetch_add(1, Ordering::Relaxed);
        (
            Self {
                pending,
                done,
                completed: false,
            },
            rx,
        )
    }

    pub fn complete(&mut self) {
        self.completed = true;
    }
}

impl Drop for RequestLifetime {
    fn drop(&mut self) {
        self.pending.fetch_sub(1, Ordering::Relaxed);
        self.done.send_replace(Some(self.completed));
    }
}

pub struct OutgoingBody {
    receiver: Option<mpsc::Receiver<Bytes>>,
    full: Option<Bytes>,
    failed: Option<Arc<AtomicBool>>,
    lifetime: Option<RequestLifetime>,
}

impl OutgoingBody {
    pub fn empty() -> Self {
        Self {
            receiver: None,
            full: None,
            failed: None,
            lifetime: None,
        }
    }

    pub fn full(bytes: Bytes) -> Self {
        Self {
            full: if bytes.is_empty() { None } else { Some(bytes) },
            ..Self::empty()
        }
    }

    pub fn channel() -> (Self, ResponseSink) {
        let (tx, rx) = mpsc::channel(2);
        let failed = Arc::new(AtomicBool::new(false));
        (
            Self {
                receiver: Some(rx),
                full: None,
                failed: Some(failed.clone()),
                lifetime: None,
            },
            ResponseSink {
                sender: PollSender::new(tx),
                failed,
                closed: false,
            },
        )
    }

    pub fn attach(&mut self, mut lifetime: RequestLifetime) {
        if self.is_end_stream() {
            lifetime.complete();
        }
        self.lifetime = Some(lifetime);
    }
}

impl Body for OutgoingBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        if let Some(bytes) = self.full.take() {
            if let Some(mut lifetime) = self.lifetime.take() {
                lifetime.complete();
            }
            return Poll::Ready(Some(Ok(Frame::data(bytes))));
        }
        if self
            .failed
            .as_ref()
            .is_some_and(|failed| failed.load(Ordering::Acquire))
        {
            self.receiver = None;
            self.lifetime = None;
            return Poll::Ready(Some(Err(io::Error::other("Response stream aborted"))));
        }
        let Some(receiver) = self.receiver.as_mut() else {
            return Poll::Ready(None);
        };
        match receiver.poll_recv(cx) {
            Poll::Ready(Some(bytes)) => Poll::Ready(Some(Ok(Frame::data(bytes)))),
            Poll::Ready(None) => {
                self.receiver = None;
                if let Some(mut lifetime) = self.lifetime.take() {
                    lifetime.complete();
                }
                Poll::Ready(None)
            }
            Poll::Pending => Poll::Pending,
        }
    }

    fn is_end_stream(&self) -> bool {
        self.receiver.is_none() && self.full.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        if self.receiver.is_none() {
            SizeHint::with_exact(self.full.as_ref().map_or(0, |bytes| bytes.len() as u64))
        } else {
            SizeHint::default()
        }
    }
}

pub struct ResponseSink {
    sender: PollSender<Bytes>,
    failed: Arc<AtomicBool>,
    closed: bool,
}

impl ByteSink for ResponseSink {
    fn poll_write(&mut self, cx: &mut Context<'_>, chunk: &mut Bytes) -> Poll<io::Result<()>> {
        if self.closed {
            return Poll::Ready(Err(io::Error::other("Response sink closed")));
        }
        match self.sender.poll_reserve(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(_)) => Poll::Ready(Err(io::Error::other("Client disconnected"))),
            Poll::Ready(Ok(())) => {
                let count = chunk.len().min(64 * 1024);
                let bytes = chunk.split_to(count);
                Poll::Ready(
                    self.sender
                        .send_item(bytes)
                        .map_err(|_| io::Error::other("Client disconnected")),
                )
            }
        }
    }

    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.closed = true;
        self.sender.close();
        Poll::Ready(Ok(()))
    }

    fn abort(&mut self) {
        if !self.closed {
            self.failed.store(true, Ordering::Release);
            self.closed = true;
            self.sender.abort_send();
            self.sender.close();
        }
    }
}

impl Drop for ResponseSink {
    fn drop(&mut self) {
        self.abort();
    }
}
