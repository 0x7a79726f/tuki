#[derive(Debug, thiserror::Error)]
pub enum TukiError {
    #[error(transparent)]
    QuickJs(#[from] rquickjs::Error),

    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Exception(String),

    #[error("Top-level await did not resolve")]
    UnsettledTopLevelAwait,
}
