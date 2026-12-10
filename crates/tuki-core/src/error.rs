#[derive(Debug, thiserror::Error)]
pub enum TukiError {
    #[error(transparent)]
    Resolution(#[from] crate::module_loader::resolver::ResolutionError),

    #[error(transparent)]
    QuickJs(#[from] rquickjs::Error),

    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Exception(String),

    #[error("Unhandled promise rejection: {0}")]
    UnhandledPromiseRejection(String),

    #[error("{0}")]
    Module(String),

    #[error("Top-level await did not resolve")]
    UnsettledTopLevelAwait,

    #[error("Event loop channel closed unexpectedly")]
    EventLoopClosed,

    /// JavaScript requested that the runtime stop, for example through `process.exit()`.
    #[error("Runtime exited with code {0}")]
    Exit(i32),
}

impl From<rquickjs::CaughtError<'_>> for TukiError {
    fn from(error: rquickjs::CaughtError<'_>) -> Self {
        match error {
            rquickjs::CaughtError::Error(err) => Self::QuickJs(err),
            err => Self::Exception(err.to_string()),
        }
    }
}
