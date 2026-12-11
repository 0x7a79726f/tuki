#[derive(Debug, thiserror::Error)]
pub enum TukiError {
    #[error(transparent)]
    Resolution(#[from] crate::module_loader::resolver::ResolutionError),

    /// The engine or a native operation failed outside JavaScript.
    #[error("{0}")]
    Engine(String),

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

    /// The VM was interrupted earlier, for example by an exit request, and cannot run
    /// more JavaScript.
    #[error("Execution was terminated")]
    Terminated,
}

/// Native failures outside a JavaScript call, such as missing host state. Exceptions
/// thrown by JavaScript are converted with their context, which can describe them.
impl From<crate::values::Error> for TukiError {
    fn from(error: crate::values::Error) -> Self {
        Self::Engine(error.to_string())
    }
}
