//! Where a runtime's standard output and error go.
//!
//! Node runs worker threads with their own `process.stdout` and `process.stderr`, which
//! forward to the parent thread instead of writing to the process descriptors. A worker
//! runtime installs a [`StdioRedirect`], and every native writer (console, process
//! streams, warnings) sends its bytes there.

use std::sync::Arc;

use crate::{
    state,
    values::{Ctx, Result},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StdioStream {
    Stdout,
    Stderr,
}

impl StdioStream {
    /// The stream for a descriptor number, if it is 1 or 2.
    pub fn from_fd(fd: u32) -> Option<Self> {
        match fd {
            1 => Some(Self::Stdout),
            2 => Some(Self::Stderr),
            _ => None,
        }
    }
}

type Sink = dyn Fn(StdioStream, &[u8]) + Send + Sync;

/// Receives everything the runtime writes to standard output or error.
#[derive(Clone)]
pub struct StdioRedirect(Arc<Sink>);

impl StdioRedirect {
    pub fn new(sink: impl Fn(StdioStream, &[u8]) + Send + Sync + 'static) -> Self {
        Self(Arc::new(sink))
    }

    pub fn write(&self, stream: StdioStream, bytes: &[u8]) {
        (self.0)(stream, bytes);
    }
}

/// Install `redirect` for this runtime.
pub fn redirect(ctx: Ctx<'_>, redirect: StdioRedirect) -> Result<()> {
    state::with_state(ctx, |state| state.insert(redirect).map(drop))
}

/// The runtime's redirect, or `None` when output goes to the process descriptors.
pub fn redirected(ctx: Ctx<'_>) -> Option<StdioRedirect> {
    state::with_state(ctx, |state| {
        Ok(state.get::<StdioRedirect>().ok().map(|sink| sink.clone()))
    })
    .ok()
    .flatten()
}
