//! Plaintext stream sockets: TCP, and on Unix also Unix domain sockets, which Node calls
//! IPC sockets or pipes. Both share the same JavaScript socket handle.

use std::{io, net::SocketAddr};

#[cfg(unix)]
use std::path::PathBuf;

use socket2::SockRef;
use tokio::net::{TcpListener, TcpStream};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};

pub enum Stream {
    Tcp(TcpStream),
    #[cfg(unix)]
    Unix(UnixStream),
}

impl Stream {
    pub async fn readable(&self) -> io::Result<()> {
        match self {
            Self::Tcp(stream) => stream.readable().await,
            #[cfg(unix)]
            Self::Unix(stream) => stream.readable().await,
        }
    }

    pub fn try_read(&self, bytes: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Tcp(stream) => stream.try_read(bytes),
            #[cfg(unix)]
            Self::Unix(stream) => stream.try_read(bytes),
        }
    }

    pub async fn writable(&self) -> io::Result<()> {
        match self {
            Self::Tcp(stream) => stream.writable().await,
            #[cfg(unix)]
            Self::Unix(stream) => stream.writable().await,
        }
    }

    pub fn try_write(&self, bytes: &[u8]) -> io::Result<usize> {
        match self {
            Self::Tcp(stream) => stream.try_write(bytes),
            #[cfg(unix)]
            Self::Unix(stream) => stream.try_write(bytes),
        }
    }

    pub fn socket(&self) -> SockRef<'_> {
        match self {
            Self::Tcp(stream) => SockRef::from(stream),
            #[cfg(unix)]
            Self::Unix(stream) => SockRef::from(stream),
        }
    }

    /// The TCP socket, for options that only apply to TCP. Node ignores `setNoDelay()`
    /// and `setKeepAlive()` on pipes.
    pub fn tcp(&self) -> Option<&TcpStream> {
        match self {
            Self::Tcp(stream) => Some(stream),
            #[cfg(unix)]
            Self::Unix(_) => None,
        }
    }
}

/// An accepted or connected stream with the addresses JavaScript reports. Unix domain
/// sockets have no IP addresses, so Node reports them as undefined.
pub struct Connected {
    pub stream: Stream,
    pub local: Option<SocketAddr>,
    pub peer: Option<SocketAddr>,
}

impl Connected {
    pub fn new(stream: TcpStream) -> io::Result<Self> {
        let peer = stream.peer_addr()?;
        Self::accepted(stream, peer)
    }

    pub fn accepted(stream: TcpStream, peer: SocketAddr) -> io::Result<Self> {
        // Snapshot addresses before dispatching to JS. A queued connection may have
        // been reset by then, and getpeername can fail even though accept succeeded.
        let local = stream.local_addr()?;
        Ok(Self {
            stream: Stream::Tcp(stream),
            local: Some(local),
            peer: Some(peer),
        })
    }

    #[cfg(unix)]
    pub fn unix(stream: UnixStream) -> Self {
        Self {
            stream: Stream::Unix(stream),
            local: None,
            peer: None,
        }
    }
}

pub enum Listener {
    Tcp(TcpListener),
    #[cfg(unix)]
    Unix {
        listener: UnixListener,
        path: PathBuf,
    },
}

impl Listener {
    pub async fn accept(&self) -> io::Result<Connected> {
        match self {
            Self::Tcp(listener) => {
                let (stream, peer) = listener.accept().await?;
                Connected::accepted(stream, peer)
            }
            #[cfg(unix)]
            Self::Unix { listener, .. } => {
                let (stream, _) = listener.accept().await?;
                Ok(Connected::unix(stream))
            }
        }
    }
}

#[cfg(unix)]
impl Drop for Listener {
    fn drop(&mut self) {
        // libuv removes a pipe's socket file when the server closes, so the path can be
        // listened on again.
        if let Self::Unix { path, .. } = self {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Bind a Unix domain socket server at `path`. `readable` and `writable` grant those
/// permissions to all users, like Node's `readableAll` and `writableAll`.
#[cfg(unix)]
pub fn bind_path(path: &str, backlog: u32, readable: bool, writable: bool) -> io::Result<Listener> {
    use std::os::unix::fs::PermissionsExt;

    let socket = socket2::Socket::new(socket2::Domain::UNIX, socket2::Type::STREAM, None)?;
    socket.bind(&socket2::SockAddr::unix(path)?)?;

    let path = PathBuf::from(path);
    let listener = (|| {
        if readable || writable {
            let mut mode = std::fs::metadata(&path)?.permissions().mode();
            if readable {
                mode |= 0o444;
            }
            if writable {
                mode |= 0o222;
            }
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode))?;
        }

        socket.listen(backlog.min(i32::MAX as u32) as i32)?;
        socket.set_nonblocking(true)?;
        UnixListener::from_std(socket.into())
    })();

    match listener {
        Ok(listener) => Ok(Listener::Unix { listener, path }),
        Err(error) => {
            // The bind created the file. Remove it so a failed listen leaves nothing behind.
            let _ = std::fs::remove_file(&path);
            Err(error)
        }
    }
}

#[cfg(not(unix))]
pub fn bind_path(_: &str, _: u32, _: bool, _: bool) -> io::Result<Listener> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "IPC servers are not supported on this platform",
    ))
}

#[cfg(unix)]
pub async fn connect_path(path: &str) -> io::Result<Connected> {
    UnixStream::connect(path).await.map(Connected::unix)
}

#[cfg(not(unix))]
pub async fn connect_path(_: &str) -> io::Result<Connected> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "IPC sockets are not supported on this platform",
    ))
}
