//! Tuki-to-Tuki IPC. A loopback socket authenticated by a random per-child token
//! keeps IPC independent of platform-specific descriptor and HANDLE inheritance.
use std::{
    io,
    net::{Ipv4Addr, SocketAddrV4},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{
        TcpListener, TcpStream,
        tcp::{OwnedReadHalf, OwnedWriteHalf},
    },
    sync::{Mutex, watch},
};
use tuki_core::{
    bytes::Bytes,
    op, ops,
    scheduling::TaskId,
    state,
    values::{Ctx, Error, IntoJs, NativeObject, Promise, Result, Value},
};

const MAX_FRAME: usize = 16 * 1024 * 1024;
const RECORD_VERSION: u8 = 1;

#[op]
pub fn ipc_serialize(value: Value<'_>) -> Result<Bytes> {
    let record = tuki_core::structured_data::serialize_message(&value)?;
    if record.len() >= MAX_FRAME {
        return Err(Error::range_error("IPC message exceeds 16 MiB"));
    }
    let mut bytes = Vec::with_capacity(record.len() + 1);
    bytes.push(RECORD_VERSION);
    bytes.extend(record);
    Ok(Bytes(bytes))
}

#[op]
pub fn ipc_deserialize<'js>(ctx: Ctx<'js>, bytes: Bytes) -> Result<Value<'js>> {
    if bytes.0.len() > MAX_FRAME || bytes.0.first() != Some(&RECORD_VERSION) {
        return Err(Error::message(
            "Invalid or unsupported IPC serialization record",
        ));
    }
    tuki_core::structured_data::deserialize_message(ctx, &bytes.0[1..])
}
const PORT: &str = "TUKI_IPC_PORT";
const TOKEN: &str = "TUKI_IPC_TOKEN";
struct Connection {
    read: Mutex<OwnedReadHalf>,
    write: Mutex<OwnedWriteHalf>,
}
#[derive(Clone)]
enum Ready {
    Pending,
    Connected(Arc<Connection>),
    Failed(String),
    Closed,
}

struct Channel {
    ready: watch::Sender<Ready>,
    closed: watch::Sender<bool>,
}
impl Channel {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            ready: watch::channel(Ready::Pending).0,
            closed: watch::channel(false).0,
        })
    }
    fn close(&self) {
        self.closed.send_replace(true);
        self.ready.send_replace(Ready::Closed);
    }
    fn publish(&self, result: io::Result<TcpStream>) {
        let ready = match result {
            Ok(stream) => {
                let (read, write) = stream.into_split();
                Ready::Connected(Arc::new(Connection {
                    read: Mutex::new(read),
                    write: Mutex::new(write),
                }))
            }
            Err(error) => Ready::Failed(error.to_string()),
        };
        self.ready.send_if_modified(|current| {
            if matches!(current, Ready::Pending) {
                *current = ready;
                true
            } else {
                false
            }
        });
    }
    async fn connection(&self) -> std::result::Result<Arc<Connection>, String> {
        let mut receiver = self.ready.subscribe();
        loop {
            let current = receiver.borrow_and_update().clone();
            match current {
                Ready::Connected(connection) => return Ok(connection),
                Ready::Failed(error) => return Err(error),
                Ready::Closed => return Err("IPC channel closed".into()),
                Ready::Pending => {}
            }
            receiver
                .changed()
                .await
                .map_err(|_| "IPC channel closed".to_owned())?;
        }
    }
}
pub struct IpcHandle {
    channel: Arc<Channel>,
    tasks: [Option<TaskId>; 3],
    referenced: bool,
}
impl Drop for IpcHandle {
    fn drop(&mut self) {
        self.channel.close();
    }
}
fn token_string(token: &[u8; 32]) -> String {
    token.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn parse_token(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64 || !value.is_ascii() {
        return None;
    }
    let mut token = [0; 32];
    for (i, byte) in token.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(token)
}
async fn accept(listener: std::net::TcpListener, token: [u8; 32]) -> io::Result<TcpStream> {
    let listener = TcpListener::from_std(listener)?;
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let (mut socket, _) = listener.accept().await?;
            let mut candidate = [0; 32];
            let result = tokio::time::timeout(
                Duration::from_millis(250),
                socket.read_exact(&mut candidate),
            )
            .await;
            if matches!(result, Ok(Ok(_)))
                && candidate
                    .iter()
                    .zip(token)
                    .fold(0u8, |difference, (a, b)| difference | (*a ^ b))
                    == 0
            {
                socket.set_nodelay(true)?;
                socket.write_all(&[1]).await?;
                return Ok(socket);
            }
        }
    })
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "IPC connection timed out"))?
}
async fn connect(port: u16, token: [u8; 32]) -> io::Result<TcpStream> {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut socket = TcpStream::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)).await?;
        socket.set_nodelay(true)?;
        socket.write_all(&token).await?;
        if socket.read_u8().await? != 1 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(socket)
    })
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "IPC connection timed out"))?
}
fn start<'js>(
    ctx: Ctx<'js>,
    future: impl std::future::Future<Output = io::Result<TcpStream>> + Send + 'static,
    referenced: bool,
) -> Result<NativeObject<'js, IpcHandle>> {
    let channel = Channel::new();
    let worker = channel.clone();
    let mut closed = worker.closed.subscribe();
    let (_, id) = ops::spawn_tracked(
        ctx,
        async move {
            let result = tokio::select! {
                biased;
                _ = closed.changed() => return Ok::<(), String>(()),
                result = future => result,
            };
            worker.publish(result);
            Ok(())
        },
        referenced,
    )?;
    NativeObject::new(
        ctx,
        IpcHandle {
            channel,
            tasks: [Some(id), None, None],
            referenced,
        },
    )
}
#[op]
pub fn ipc_listen<'js>(ctx: Ctx<'js>) -> Result<Value<'js>> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| Error::message(e.to_string()))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| Error::message(e.to_string()))?;
    let port = listener
        .local_addr()
        .map_err(|e| Error::message(e.to_string()))?
        .port();
    let mut token = [0; 32];
    getrandom::fill(&mut token).map_err(|e| Error::message(e.to_string()))?;
    let handle = start(ctx, accept(listener, token), true)?;
    vec![
        handle.into_js(ctx)?,
        port.to_string().into_js(ctx)?,
        token_string(&token).into_js(ctx)?,
    ]
    .into_js(ctx)
}
#[op]
pub fn ipc_child<'js>(ctx: Ctx<'js>) -> Result<Value<'js>> {
    let info = state::with_state(ctx, |state| {
        let Ok(config) = state.get::<crate::ProcessConfig>() else {
            return Ok(None);
        };
        let port = config
            .variable(PORT)
            .and_then(|port| port.parse::<u16>().ok());
        let token = config.variable(TOKEN).and_then(parse_token);
        Ok(port.zip(token))
    })?;
    match info {
        Some((port, token)) => start(ctx, connect(port, token), false)?.into_js(ctx),
        None => Ok(ctx.undefined()),
    }
}
#[op]
pub fn ipc_read<'js>(ctx: Ctx<'js>, handle: NativeObject<'js, IpcHandle>) -> Result<Promise<'js>> {
    let (channel, referenced) = {
        let handle = handle.borrow()?;
        (handle.channel.clone(), handle.referenced)
    };
    let mut closed = channel.closed.subscribe();
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            if *closed.borrow() {
                return Ok::<Option<Bytes>, String>(None);
            }
            tokio::select! {
                biased;
                _ = closed.changed() => Ok(None),
                result = async {
                    let connection = channel.connection().await?;
                    let mut reader = connection.read.lock().await;
                    let mut header = [0u8; 4];
                    let n = reader.read(&mut header[..1]).await.map_err(|e| e.to_string())?;
                    if n == 0 { return Ok(None); }
                    reader.read_exact(&mut header[1..]).await.map_err(|e| e.to_string())?;
                    let length = u32::from_be_bytes(header) as usize;
                    if length > MAX_FRAME { return Err("IPC frame exceeds limit".into()); }
                    let mut bytes = vec![0; length];
                    reader.read_exact(&mut bytes).await.map_err(|e| e.to_string())?;
                    Ok(Some(Bytes(bytes)))
                } => result,
            }
        },
        referenced,
    )?;
    handle.borrow_mut()?.tasks[1] = Some(task);
    Ok(promise)
}
#[op]
pub fn ipc_send<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, IpcHandle>,
    message: Bytes,
) -> Result<Promise<'js>> {
    let message = message.0;
    if message.len() > MAX_FRAME {
        return Err(Error::range_error("IPC message exceeds 16 MiB"));
    }
    let channel = handle.borrow()?.channel.clone();
    let mut closed = channel.closed.subscribe();
    // Writes remain referenced until completion, like queued pipe writes.
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            if *closed.borrow() {
                return Err("IPC channel closed".to_owned());
            }
            tokio::select! {
                biased;
                _ = closed.changed() => Err("IPC channel closed".to_owned()),
                result = async {
                    let connection = channel.connection().await?;
                    let mut writer = connection.write.lock().await;
                    writer.write_u32(message.len() as u32).await.map_err(|e| e.to_string())?;
                    writer.write_all(&message).await.map_err(|e| e.to_string())
                } => result,
            }
        },
        true,
    )?;
    handle.borrow_mut()?.tasks[2] = Some(task);
    Ok(promise)
}
#[op]
pub fn ipc_close(handle: NativeObject<'_, IpcHandle>) -> Result<()> {
    handle.borrow()?.channel.close();
    Ok(())
}
#[op]
pub fn ipc_ref(ctx: Ctx<'_>, handle: NativeObject<'_, IpcHandle>, referenced: bool) -> Result<()> {
    let mut handle = handle.borrow_mut()?;
    handle.referenced = referenced;
    for task in handle.tasks[..2].iter().flatten() {
        ops::set_referenced(ctx, *task, referenced)?;
    }
    Ok(())
}
