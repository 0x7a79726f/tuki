//! Scheduling for asynchronous cryptographic work.

use std::sync::Arc;

use tokio::sync::Semaphore;
use tuki_core::rquickjs::{self, ArrayBuffer, Ctx, IntoJs, Promise, Value};
use tuki_core::{ops, state};

/// Inputs up to this size are processed on the JavaScript thread before the promise
/// settles from the event loop. Larger inputs are copied and processed on Tokio's
/// blocking pool so a large digest or MAC does not stall JavaScript.
pub const INLINE_BYTES: usize = 16 * 1024;

/// Upper bound on concurrent blocking jobs per runtime. This matches libuv's default
/// thread pool size in Node and bounds memory held by concurrent scrypt calls.
const MAX_CONCURRENT_JOBS: usize = 4;

/// Per-runtime limit on CPU-heavy jobs running on Tokio's blocking pool.
pub struct CryptoState {
    jobs: Arc<Semaphore>,
}

impl CryptoState {
    pub fn new() -> Self {
        let parallelism = std::thread::available_parallelism().map_or(1, usize::from);

        Self {
            jobs: Arc::new(Semaphore::new(parallelism.min(MAX_CONCURRENT_JOBS))),
        }
    }
}

/// Bytes returned to JavaScript as an `ArrayBuffer`, as Web Crypto requires.
pub struct BufferResult(pub Vec<u8>);

impl<'js> IntoJs<'js> for BufferResult {
    fn into_js(self, ctx: &Ctx<'js>) -> rquickjs::Result<Value<'js>> {
        Ok(ArrayBuffer::new(ctx.clone(), self.0)?.into_value())
    }
}

/// Settle a promise from the event loop with a result computed synchronously. The
/// promise never settles before the calling JavaScript returns.
pub fn ready<'js, T>(ctx: &Ctx<'js>, result: Result<T, String>) -> rquickjs::Result<Promise<'js>>
where
    T: Send + 'static + for<'a> IntoJs<'a>,
{
    ops::spawn(ctx, std::future::ready(result))
}

/// Run `work` on Tokio's blocking pool once a job permit is available. Cancelling the
/// runtime drops the pending promise, but work that has started runs to completion.
pub fn blocking<'js, T, F>(ctx: &Ctx<'js>, work: F) -> rquickjs::Result<Promise<'js>>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static + for<'a> IntoJs<'a>,
{
    let jobs = state::with_state(ctx, |state| Ok(state.get::<CryptoState>()?.jobs.clone()))?;

    ops::spawn(ctx, async move {
        let permit = jobs
            .acquire_owned()
            .await
            .map_err(|_| "Crypto job queue is closed".to_owned())?;

        tokio::task::spawn_blocking(move || {
            let result = work();

            drop(permit);

            result
        })
        .await
        .map_err(|error| error.to_string())?
    })
}
