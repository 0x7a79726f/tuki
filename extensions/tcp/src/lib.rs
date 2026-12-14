//! Raw TCP transport. Native handles own sockets; no engine values cross threads.
use socket2::{SockRef, TcpKeepalive};
use std::{
    io,
    net::{Shutdown, SocketAddr, ToSocketAddrs},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, ReadHalf},
    net::{TcpListener, TcpSocket, TcpStream},
    sync::{Mutex, mpsc, oneshot, watch},
};
use tuki_core::{
    bytes::{Bytes, with_bytes},
    extension, op, ops,
    scheduling::TaskId,
    values::{Ctx, Error, FromJs, IntoJs, NativeObject, Promise, Result, Uint8Array, Value},
};

// Preserve OS error metadata for the public API and future Node adapter.
struct Io<T>(io::Result<T>);

impl<'js, T: IntoJs<'js>> IntoJs<'js> for Io<T> {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        match self.0 {
            Ok(value) => vec![value.into_js(ctx)?, ctx.null()].into_js(ctx),
            Err(error) => {
                let detail = vec![
                    error.to_string().into_js(ctx)?,
                    error.raw_os_error().into_js(ctx)?,
                    format!("{:?}", error.kind()).into_js(ctx)?,
                ]
                .into_js(ctx)?;
                vec![ctx.undefined(), detail].into_js(ctx)
            }
        }
    }
}

mod secure;
use secure::{PrefixedStream, SecureConnected, SecureIo};

struct SocketHandle {
    stream: Option<Arc<TcpStream>>,
    secure: Option<Arc<SecureIo>>,
    read_cancel: watch::Sender<()>,
    handshake: Option<TaskId>,
    closed: watch::Sender<bool>,
    hold: Option<TaskId>,
    referenced: bool,
}

impl SocketHandle {
    fn close(&mut self) {
        self.closed.send_replace(true);
        if let Some(secure) = self.secure.take() {
            let _ = secure.control.shutdown(Shutdown::Both);
        }
        if let Some(stream) = self.stream.take() {
            let _ = SockRef::from(&*stream).shutdown(Shutdown::Both);
        }
    }
    fn stream(&self) -> Result<Arc<TcpStream>> {
        self.stream
            .clone()
            .ok_or_else(|| Error::message("Socket is closed"))
    }
}

impl Drop for SocketHandle {
    fn drop(&mut self) {
        self.close();
    }
}

struct ListenerHandle {
    listener: Option<Arc<TcpListener>>,
    closed: watch::Sender<bool>,
    task: Option<TaskId>,
    referenced: bool,
}
impl Drop for ListenerHandle {
    fn drop(&mut self) {
        self.closed.send_replace(true);
    }
}

fn address<'js>(ctx: Ctx<'js>, addr: SocketAddr) -> Result<Value<'js>> {
    vec![
        addr.ip().to_string().into_js(ctx)?,
        u32::from(addr.port()).into_js(ctx)?,
        (if addr.is_ipv4() { "IPv4" } else { "IPv6" }).into_js(ctx)?,
    ]
    .into_js(ctx)
}

struct Connected {
    stream: TcpStream,
    local: SocketAddr,
    peer: SocketAddr,
}

impl Connected {
    fn new(stream: TcpStream) -> io::Result<Self> {
        let peer = stream.peer_addr()?;
        Self::accepted(stream, peer)
    }

    fn accepted(stream: TcpStream, peer: SocketAddr) -> io::Result<Self> {
        // Snapshot addresses before dispatching to JS. A queued connection may have
        // been reset by then, and getpeername can fail even though accept succeeded.
        let local = stream.local_addr()?;
        Ok(Self {
            stream,
            local,
            peer,
        })
    }
}

impl<'js> IntoJs<'js> for Connected {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let handle = NativeObject::new(
            ctx,
            SocketHandle {
                stream: Some(Arc::new(self.stream)),
                secure: None,
                read_cancel: watch::channel(()).0,
                handshake: None,
                closed: watch::channel(false).0,
                hold: None,
                referenced: true,
            },
        )?;
        vec![
            handle.into_js(ctx)?,
            address(ctx, self.local)?,
            address(ctx, self.peer)?,
        ]
        .into_js(ctx)
    }
}

struct Bound(TcpListener);
impl<'js> IntoJs<'js> for Bound {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let local = self
            .0
            .local_addr()
            .map_err(|e| Error::message(e.to_string()))?;
        let handle = NativeObject::new(
            ctx,
            ListenerHandle {
                listener: Some(Arc::new(self.0)),
                closed: watch::channel(false).0,
                task: None,
                referenced: true,
            },
        )?;
        vec![handle.into_js(ctx)?, address(ctx, local)?].into_js(ctx)
    }
}

// Binding is synchronous for the native Tuki API, but the listener is nonblocking.
// The VM runs inside the same Tokio runtime used by spawn_tracked.
fn bind_address(
    address: SocketAddr,
    backlog: u32,
    ipv6_only: bool,
    reuse_port: bool,
) -> io::Result<Bound> {
    let socket = socket2::Socket::new(
        socket2::Domain::for_address(address),
        socket2::Type::STREAM,
        Some(socket2::Protocol::TCP),
    )?;
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    if reuse_port {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        socket.set_reuse_port(true)?;
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        return Err(io::ErrorKind::Unsupported.into());
    }
    if address.is_ipv6() {
        socket.set_only_v6(ipv6_only)?;
    }
    socket.bind(&address.into())?;
    socket.listen(backlog.min(i32::MAX as u32) as i32)?;
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket.into()).map(Bound)
}

fn bind_addresses(
    addresses: impl Iterator<Item = SocketAddr>,
    backlog: u32,
    ipv6_only: bool,
    reuse_port: bool,
) -> io::Result<Bound> {
    let mut last = None;
    for address in addresses {
        match bind_address(address, backlog, ipv6_only, reuse_port) {
            Ok(listener) => return Ok(listener),
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| io::ErrorKind::AddrNotAvailable.into()))
}

#[op]
fn tcp_bind<'js>(ctx: Ctx<'js>, hostname: String, port: u32) -> Result<Value<'js>> {
    let port = u16::try_from(port).map_err(|_| Error::range_error("Invalid port"))?;
    // DNS for a bind hostname may block, just as in tuki:http. Node's
    // asynchronous listener API uses tcp_bind_options instead.
    let result = (hostname.as_str(), port)
        .to_socket_addrs()
        .and_then(|addresses| bind_addresses(addresses, 511, false, false));
    Io(result).into_js(ctx)
}

#[op]
fn tcp_connect<'js>(ctx: Ctx<'js>, hostname: String, port: u32) -> Result<Promise<'js>> {
    let port = u16::try_from(port).map_err(|_| Error::range_error("Invalid port"))?;
    let cache = tuki_core::dns_cache::cache(ctx)?;
    ops::spawn(ctx, async move {
        let result = async {
            let addresses = cache.resolve(&hostname, port).await?;
            let result = TcpStream::connect(addresses.as_slice())
                .await
                .and_then(Connected::new);
            if result.is_err() {
                cache.invalidate(&hostname);
            }
            result
        }
        .await;
        Ok::<_, String>(Io(result))
    })
}

struct PendingConnect {
    cancel: watch::Sender<bool>,
    task: TaskId,
}
impl Drop for PendingConnect {
    fn drop(&mut self) {
        self.cancel.send_replace(true);
    }
}

async fn connect_with_options(
    cache: tuki_core::dns_cache::Cache,
    host: String,
    port: u16,
    local: String,
    local_port: u16,
    family: u32,
    attempt_timeout_ms: u32,
) -> io::Result<Connected> {
    let mut last = None;
    let mut addresses: Vec<_> = cache
        .resolve(&host, port)
        .await?
        .into_iter()
        .filter(|address| (family != 4 || address.is_ipv4()) && (family != 6 || address.is_ipv6()))
        .collect();
    if attempt_timeout_ms != 0 && addresses.len() > 1 {
        // Preserve DNS order within each family and alternate families, starting
        // with the family of the first resolved address.
        let ipv4_first = addresses[0].is_ipv4();
        let (mut first, mut second): (
            std::collections::VecDeque<_>,
            std::collections::VecDeque<_>,
        ) = addresses
            .drain(..)
            .partition(|address| address.is_ipv4() == ipv4_first);
        while !first.is_empty() || !second.is_empty() {
            if let Some(address) = first.pop_front() {
                addresses.push(address);
            }
            if let Some(address) = second.pop_front() {
                addresses.push(address);
            }
        }
    }
    let count = addresses.len();
    for (index, address) in addresses.into_iter().enumerate() {
        let connect = async {
            let socket = if address.is_ipv4() {
                TcpSocket::new_v4()?
            } else {
                TcpSocket::new_v6()?
            };
            if !local.is_empty() || local_port != 0 {
                let ip: std::net::IpAddr = if local.is_empty() {
                    if address.is_ipv4() {
                        std::net::Ipv4Addr::UNSPECIFIED.into()
                    } else {
                        std::net::Ipv6Addr::UNSPECIFIED.into()
                    }
                } else {
                    local
                        .parse()
                        .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?
                };
                socket.bind(SocketAddr::new(ip, local_port))?;
            }
            socket.connect(address).await.and_then(Connected::new)
        };
        let result = if attempt_timeout_ms != 0 && index + 1 < count {
            match tokio::time::timeout(
                Duration::from_millis(u64::from(attempt_timeout_ms)),
                connect,
            )
            .await
            {
                Ok(result) => result,
                Err(_) => Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Address connection attempt timed out",
                )),
            }
        } else {
            connect.await
        };
        match result {
            Ok(stream) => return Ok(stream),
            Err(error) => last = Some(error),
        }
    }
    cache.invalidate(&host);
    Err(last
        .unwrap_or_else(|| io::Error::new(io::ErrorKind::AddrNotAvailable, "No matching address")))
}

// The parameters mirror the private JavaScript call, which avoids reading an options object.
#[allow(clippy::too_many_arguments)]
#[op]
fn tcp_connect_start<'js>(
    ctx: Ctx<'js>,
    hostname: String,
    port: u32,
    local: String,
    local_port: u32,
    family: u32,
    referenced: bool,
    attempt_timeout_ms: u32,
) -> Result<Value<'js>> {
    let port = u16::try_from(port).map_err(|_| Error::range_error("Invalid port"))?;
    let local_port =
        u16::try_from(local_port).map_err(|_| Error::range_error("Invalid local port"))?;
    let cache = tuki_core::dns_cache::cache(ctx)?;
    let (cancel, mut closed) = watch::channel(false);
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let result = if *closed.borrow() {
                Ok(None)
            } else {
                tokio::select! {
                    biased;
                    _ = closed.changed() => Ok(None),
                    result = connect_with_options(cache, hostname, port, local, local_port, family, attempt_timeout_ms) => result.map(Some),
                }
            };
            Ok::<_, String>(Io(result))
        },
        referenced,
    )?;
    let handle = NativeObject::new(ctx, PendingConnect { cancel, task })?;
    vec![handle.into_js(ctx)?, promise.into_js(ctx)?].into_js(ctx)
}

#[op]
fn tcp_connect_cancel(handle: NativeObject<'_, PendingConnect>) -> Result<()> {
    handle.borrow()?.cancel.send_replace(true);
    Ok(())
}

#[op]
fn tcp_connect_ref(
    ctx: Ctx<'_>,
    handle: NativeObject<'_, PendingConnect>,
    referenced: bool,
) -> Result<()> {
    ops::set_referenced(ctx, handle.borrow()?.task, referenced)
}

#[op]
fn tcp_bind_options<'js>(
    ctx: Ctx<'js>,
    hostname: String,
    port: u32,
    backlog: u32,
    ipv6_only: bool,
    reuse_port: bool,
) -> Result<Promise<'js>> {
    let port = u16::try_from(port).map_err(|_| Error::range_error("Invalid port"))?;
    ops::spawn(ctx, async move {
        let result = async {
            let addresses = tokio::net::lookup_host((hostname.as_str(), port)).await?;
            bind_addresses(addresses, backlog, ipv6_only, reuse_port)
        }
        .await;
        Ok::<_, String>(Io(result))
    })
}

#[op]
fn tcp_accept<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, ListenerHandle>,
) -> Result<Promise<'js>> {
    let (listener, mut closed, referenced) = {
        let h = handle.borrow()?;
        (h.listener.clone(), h.closed.subscribe(), h.referenced)
    };
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let result = match listener {
                Some(listener) if !*closed.borrow() => tokio::select! {
                    biased;
                    _ = closed.changed() => Ok(None),
                    result = listener.accept() => result.and_then(|(stream, peer)| Connected::accepted(stream, peer).map(Some)),
                },
                _ => Ok(None),
            };
            Ok::<_, String>(Io(result))
        },
        referenced,
    )?;
    handle.borrow_mut()?.task = Some(task);
    Ok(promise)
}

#[op]
fn tcp_listener_close(ctx: Ctx<'_>, handle: NativeObject<'_, ListenerHandle>) -> Result<()> {
    let mut h = handle.borrow_mut()?;
    h.closed.send_replace(true);
    h.listener.take();
    if let Some(task) = h.task {
        ops::set_referenced(ctx, task, true)?;
    }
    Ok(())
}

#[op]
fn tcp_listener_ref(
    ctx: Ctx<'_>,
    handle: NativeObject<'_, ListenerHandle>,
    referenced: bool,
) -> Result<()> {
    let mut h = handle.borrow_mut()?;
    h.referenced = referenced;
    if let Some(task) = h.task {
        ops::set_referenced(ctx, task, referenced)?;
    }
    Ok(())
}

// A socket keeps the runtime alive even while paused or half-closed. Individual
// read/readiness operations do not own event-loop liveness.
#[op]
fn tcp_hold(ctx: Ctx<'_>, handle: NativeObject<'_, SocketHandle>) -> Result<()> {
    let mut h = handle.borrow_mut()?;
    if h.hold.is_some() || (h.stream.is_none() && h.secure.is_none()) {
        return Ok(());
    }
    let mut closed = h.closed.subscribe();
    let (_, task) = ops::spawn_tracked(
        ctx,
        async move {
            if !*closed.borrow() {
                let _ = closed.changed().await;
            }
            Ok::<(), String>(())
        },
        h.referenced,
    )?;
    h.hold = Some(task);
    Ok(())
}

#[op]
fn tcp_socket_ref(
    ctx: Ctx<'_>,
    handle: NativeObject<'_, SocketHandle>,
    referenced: bool,
) -> Result<()> {
    let mut h = handle.borrow_mut()?;
    h.referenced = referenced;
    for task in [h.hold, h.handshake].into_iter().flatten() {
        ops::set_referenced(ctx, task, referenced)?;
    }
    Ok(())
}
#[op]
fn tcp_tls_upgrade<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
    config: NativeObject<'js, tuki_tls::Config>,
    servername: String,
    timeout: u32,
    prefix: Bytes,
) -> Result<Promise<'js>> {
    let config = config.borrow()?.clone();
    let verify = config.verifies_peer();

    let (stream, mut closed, referenced) = {
        let mut h = handle.borrow_mut()?;
        let stream = h
            .stream
            .take()
            .ok_or_else(|| Error::message("Socket is not an idle plaintext connection"))?;

        let stream = match Arc::try_unwrap(stream) {
            Ok(stream) => stream,
            Err(stream) => {
                h.stream = Some(stream);
                return Err(Error::message("Cannot upgrade a socket with active I/O"));
            }
        };

        (stream, h.closed.subscribe(), h.referenced)
    };

    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let result = if *closed.borrow() {
                Err(io::ErrorKind::Interrupted.into())
            } else {
                tokio::select! {
                    biased;

                    _ = closed.changed() => {
                        Err(io::ErrorKind::Interrupted.into())
                    },

                    result = tuki_tls::handshake(
                        PrefixedStream::new(stream, prefix.0),
                        config,
                        servername.clone(),
                        timeout,
                    ) => result.map(|stream| SecureConnected {
                        stream,
                        verify,
                        servername,
                        referenced,
                    }),
                }
            };

            Ok::<_, String>(Io(result))
        },
        referenced,
    )?;

    handle.borrow_mut()?.handshake = Some(task);

    Ok(promise)
}

// Cancellation is scoped to the outstanding read; it does not close the socket.
#[op]
fn tcp_cancel_read(handle: NativeObject<'_, SocketHandle>) -> Result<()> {
    handle.borrow()?.read_cancel.send_replace(());
    Ok(())
}

#[op]
fn tcp_read<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
    size: u32,
) -> Result<Promise<'js>> {
    let (stream, secure, mut closed, mut read_cancel) = {
        let h = handle.borrow()?;
        (
            h.stream.clone(),
            h.secure.clone(),
            h.closed.subscribe(),
            h.read_cancel.subscribe(),
        )
    };
    let (promise, _) = ops::spawn_tracked(
        ctx,
        async move {
            let result = if *closed.borrow() {
                Ok(None)
            } else {
                tokio::select! {
                    biased;
                    _ = closed.changed() => Ok(None),
                    _ = read_cancel.changed() => Ok(None),
                    result = async {
                        let mut bytes = vec![0; size.clamp(1, 64 * 1024) as usize];
                        if let Some(secure) = secure {
                            let n = secure.read(&mut bytes).await?;
                            if n == 0 { return Ok(None); }
                            bytes.truncate(n);
                            return Ok(Some(Bytes(bytes)));
                        }
                        let stream = stream.ok_or_else(||io::Error::from(io::ErrorKind::NotConnected))?;
                        loop {
                            stream.readable().await?;
                            match stream.try_read(&mut bytes) {
                                Ok(0) => return Ok(None),
                                Ok(n) => { bytes.truncate(n); return Ok(Some(Bytes(bytes))); }
                                Err(e) if e.kind() == io::ErrorKind::WouldBlock => continue,
                                Err(e) => return Err(e),
                            }
                        }
                    } => result,
                }
            };
            Ok::<_, String>(Io(result))
        },
        false,
    )?;
    Ok(promise)
}

#[op]
fn tcp_write<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
    bytes: Uint8Array<'js>,
) -> Result<Value<'js>> {
    let h = handle.borrow()?;
    if let Some(secure) = &h.secure {
        let snapshot = Bytes::from_js(ctx, bytes.as_value())?;
        return Io(secure.write(snapshot.0)).into_js(ctx);
    }
    let stream = h.stream()?;
    // SAFETY: private transport callers snapshot shared inputs with nativeBytes.
    // try_write neither enters JS nor retains the rooted view after the syscall.
    let result = match unsafe { with_bytes(&bytes, |bytes| stream.try_write(bytes)) }? {
        Ok(n) => Ok(n as u32),
        Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(0),
        Err(e) => Err(e),
    };
    Io(result).into_js(ctx)
}

#[op]
fn tcp_writable<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
) -> Result<Promise<'js>> {
    let (stream, secure, mut closed) = {
        let h = handle.borrow()?;
        (h.stream.clone(), h.secure.clone(), h.closed.subscribe())
    };
    let (promise, _) = ops::spawn_tracked(
        ctx,
        async move {
            let result = if *closed.borrow() {
                Ok(false)
            } else {
                tokio::select! {
                    biased;
                    _ = closed.changed() => Ok(false),
                    result = async {
                        if let Some(secure) = secure { secure.writable().await }
                        else { stream.ok_or_else(||io::Error::from(io::ErrorKind::NotConnected))?.writable().await.map(|_|true) }
                    } => result,
                }
            };
            Ok::<_, String>(Io(result))
        },
        false,
    )?;
    Ok(promise)
}

#[op]
fn tcp_shutdown<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
) -> Result<Promise<'js>> {
    let (secure, stream, mut closed) = {
        let h = handle.borrow()?;
        (h.secure.clone(), h.stream.clone(), h.closed.subscribe())
    };
    let (promise, _) = ops::spawn_tracked(
        ctx,
        async move {
            let result = if *closed.borrow() {
                Ok(false)
            } else {
                tokio::select! {
                    biased;
                    _ = closed.changed() => Ok(false),
                    result = async {
                        if let Some(secure) = secure { secure.shutdown().await.map(|_|true) }
                        else { SockRef::from(&*stream.ok_or_else(||io::Error::from(io::ErrorKind::NotConnected))?).shutdown(Shutdown::Write).map(|_|true) }
                    } => result,
                }
            };
            Ok::<_, String>(Io(result))
        },
        false,
    )?;
    Ok(promise)
}

#[op]
fn tcp_close(handle: NativeObject<'_, SocketHandle>) -> Result<()> {
    handle.borrow_mut()?.close();
    Ok(())
}

#[op]
fn tcp_no_delay<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
    enabled: bool,
) -> Result<Value<'js>> {
    let h = handle.borrow()?;
    let result = if let Some(secure) = &h.secure {
        secure.control.set_tcp_nodelay(enabled)
    } else {
        h.stream()?.set_nodelay(enabled)
    };
    Io(result.map(|_| true)).into_js(ctx)
}

#[op]
fn tcp_keep_alive<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, SocketHandle>,
    enabled: bool,
    delay_ms: u32,
) -> Result<Value<'js>> {
    let h = handle.borrow()?;
    let stream = h.stream.clone();
    let socket = if let Some(secure) = &h.secure {
        SockRef::from(&secure.control)
    } else {
        SockRef::from(
            &**stream
                .as_ref()
                .ok_or_else(|| Error::message("Socket is closed"))?,
        )
    };
    let result = socket.set_keepalive(enabled).and_then(|_| {
        if enabled && delay_ms != 0 {
            socket.set_tcp_keepalive(
                &TcpKeepalive::new().with_time(Duration::from_millis(u64::from(delay_ms))),
            )
        } else {
            Ok(())
        }
    });
    Io(result.map(|_| true)).into_js(ctx)
}

extension! {
    name = "tcp",
    dependencies = ["encoding", "timers", "tls"],
    grants = ["node-net", "node-tls"],
    ops = [tcp_tls_upgrade, tcp_cancel_read, tcp_bind, tcp_bind_options, tcp_connect, tcp_connect_start, tcp_connect_cancel, tcp_connect_ref, tcp_accept, tcp_listener_close, tcp_listener_ref,
        tcp_hold, tcp_socket_ref, tcp_read, tcp_write, tcp_writable, tcp_shutdown,
        tcp_close, tcp_no_delay, tcp_keep_alive],
    modules = {
        tuki {
            Strict "tcp" => ts("mod.ts"),
            Private "tcp/private" => ts("private.ts"),
        }
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use tuki_core::{Tuki, extension::Extension, state};

    struct QueuedConnection(Option<Connected>);

    fn convert_queued_connection(ctx: Ctx<'_>) -> Result<()> {
        let connection = state::with_state(ctx, |state| {
            Ok(state.get_mut::<QueuedConnection>()?.0.take())
        })?
        .ok_or_else(|| Error::message("Missing queued connection"))?;
        connection.into_js(ctx)?;
        Ok(())
    }

    #[tokio::test]
    async fn accepted_connection_can_reach_js_after_a_peer_reset() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let client = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (stream, peer) = listener.accept().await.unwrap();
        let connection = Connected::accepted(stream, peer).unwrap();
        SockRef::from(&client)
            .set_linger(Some(Duration::ZERO))
            .unwrap();
        drop(client);

        // Wait for the reset before running the queued conversion on the VM thread.
        tokio::time::timeout(Duration::from_secs(2), async {
            let mut byte = [0];
            loop {
                connection.stream.readable().await.unwrap();
                match connection.stream.try_read(&mut byte) {
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => continue,
                    _ => break,
                }
            }
        })
        .await
        .unwrap();

        let runtime = Tuki::builder()
            .state(QueuedConnection(Some(connection)))
            .extension(Extension {
                initialize: Some(convert_queued_connection),
                ..Extension::new("tcp-reset-fixture")
            })
            .build()
            .unwrap();
        drop(runtime);
    }
}
