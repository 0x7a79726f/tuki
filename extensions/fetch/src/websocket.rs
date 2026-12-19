//! Shared RFC 6455 transport for the WebSocket client and the HTTP server.
use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{OwnedSemaphorePermit, Semaphore, mpsc, watch},
    time::{Instant, timeout},
};
use tokio_tungstenite::{
    Connector, WebSocketStream, connect_async_tls_with_config,
    tungstenite::{
        self, Message,
        client::IntoClientRequest,
        protocol::{CloseFrame, WebSocketConfig, frame::coding::CloseCode},
    },
};
use tuki_core::{
    bytes::Bytes,
    op, ops,
    values::{Ctx, Error, Function, IntoJs, NativeObject, Result, Value},
};

const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const MAX_QUEUED: usize = 16 * 1024 * 1024;
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

pub fn config() -> WebSocketConfig {
    WebSocketConfig::default()
        .read_buffer_size(8 * 1024)
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE))
        .max_write_buffer_size(MAX_MESSAGE + 256 * 1024)
}

pub struct Socket {
    commands: mpsc::Sender<Command>,
    abort: watch::Sender<bool>,
    buffered: Arc<AtomicUsize>,
}

enum Command {
    Data(Message, usize),
    Close(Option<CloseFrame>),
}

enum Kind {
    Open(String),
    Text(String),
    Binary(Vec<u8>),
    Close(u16, String, bool),
}

struct Event {
    kind: Kind,
    // Bound unread native events to one message per socket.
    _credit: Option<OwnedSemaphorePermit>,
}

impl<'js> IntoJs<'js> for Event {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        match self.kind {
            Kind::Open(protocol) => vec!["open".into_js(ctx)?, protocol.into_js(ctx)?],
            Kind::Text(text) => vec!["message".into_js(ctx)?, text.into_js(ctx)?],
            Kind::Binary(bytes) => vec!["message".into_js(ctx)?, Bytes(bytes).into_js(ctx)?],
            Kind::Close(code, reason, clean) => vec![
                "close".into_js(ctx)?,
                u32::from(code).into_js(ctx)?,
                reason.into_js(ctx)?,
                clean.into_js(ctx)?,
            ],
        }
        .into_js(ctx)
    }
}

type End = (u16, String, bool);

fn abnormal() -> End {
    (1006, String::new(), false)
}

async fn emit(events: &ops::EventSender<Event>, credit: &Arc<Semaphore>, kind: Kind) -> bool {
    let Ok(permit) = credit.clone().acquire_owned().await else {
        return false;
    };
    events.send(Event {
        kind,
        _credit: Some(permit),
    })
}

async fn exchange<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: WebSocketStream<S>,
    mut commands: mpsc::Receiver<Command>,
    buffered: &AtomicUsize,
    events: &ops::EventSender<Event>,
    credit: &Arc<Semaphore>,
) -> End {
    let mut closing = None;
    loop {
        tokio::select! {
            command = commands.recv(), if closing.is_none() => {
                match command {
                    Some(Command::Data(message, size)) => {
                        let result = timeout(WRITE_TIMEOUT, stream.send(message)).await;
                        buffered.fetch_sub(size, Ordering::Relaxed);
                        if !matches!(result, Ok(Ok(()))) { return abnormal(); }
                    }
                    Some(Command::Close(frame)) => {
                        if !matches!(timeout(WRITE_TIMEOUT, stream.send(Message::Close(frame))).await, Ok(Ok(()))) {
                            return abnormal();
                        }
                        closing = Some(Instant::now() + CLOSE_TIMEOUT);
                    }
                    None => return abnormal(),
                }
            }
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) if closing.is_none() => {
                        if !emit(events, credit, Kind::Text(text.to_string())).await { return abnormal(); }
                    }
                    Some(Ok(Message::Binary(bytes))) if closing.is_none() => {
                        if !emit(events, credit, Kind::Binary(bytes.to_vec())).await { return abnormal(); }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        // Tungstenite queues the required close reply automatically.
                        let result = timeout(WRITE_TIMEOUT, stream.flush()).await;
                        let clean = matches!(result, Ok(Ok(())) | Ok(Err(tungstenite::Error::ConnectionClosed)));
                        let (code, reason) = frame.map_or((1005, String::new()), |frame| {
                            (u16::from(frame.code), frame.reason.to_string())
                        });
                        return (code, reason, clean);
                    }
                    Some(Ok(Message::Ping(_))) => {
                        if !matches!(timeout(WRITE_TIMEOUT, stream.flush()).await, Ok(Ok(()))) {
                            return abnormal();
                        }
                    }
                    Some(Ok(_)) => {},
                    _ => return abnormal(),
                }
            }
            _ = tokio::time::sleep_until(closing.unwrap_or_else(Instant::now)), if closing.is_some() => return abnormal(),
        }
    }
}

/// The owner supplies a transport handshake and a cancellation future. Socket commands
/// and event delivery share the same implementation for clients and upgraded servers.
pub fn start<'js, S, Connect, Shutdown>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    referenced: bool,
    connect: Connect,
    shutdown: Shutdown,
) -> Result<NativeObject<'js, Socket>>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    Connect:
        Future<Output = std::result::Result<(WebSocketStream<S>, String), String>> + Send + 'static,
    Shutdown: Future<Output = ()> + Send + 'static,
{
    let (commands, rx) = mpsc::channel(64);
    let (abort, mut cancelled) = watch::channel(false);
    let buffered = Arc::new(AtomicUsize::new(0));
    let queued = buffered.clone();
    let handle = NativeObject::new(
        ctx,
        Socket {
            commands,
            abort,
            buffered,
        },
    )?;
    ops::spawn_source(ctx, callback, referenced, move |events| async move {
        let credit = Arc::new(Semaphore::new(1));
        let run = async {
            match timeout(Duration::from_secs(30), connect).await {
                Ok(Ok((stream, protocol))) => {
                    if !emit(&events, &credit, Kind::Open(protocol)).await {
                        return abnormal();
                    }
                    exchange(stream, rx, &queued, &events, &credit).await
                }
                _ => abnormal(),
            }
        };
        let (code, reason, clean) = tokio::select! {
            biased;
            _ = cancelled.wait_for(|cancelled| *cancelled) => abnormal(),
            _ = shutdown => abnormal(),
            end = run => end,
        };
        queued.store(0, Ordering::Relaxed);
        // The command receiver has been dropped before reporting the close.
        let _ = emit(&events, &credit, Kind::Close(code, reason, clean)).await;
    })?;
    Ok(handle)
}

#[op]
pub fn websocket_connect<'js>(
    ctx: Ctx<'js>,
    url: String,
    protocols: Vec<String>,
    callback: Function<'js>,
) -> Result<NativeObject<'js, Socket>> {
    let mut request = url
        .into_client_request()
        .map_err(|e| Error::type_error(e.to_string()))?;
    request.headers_mut().insert(
        "origin",
        "null"
            .parse()
            .map_err(|_| Error::message("Invalid origin"))?,
    );
    if !protocols.is_empty() {
        request.headers_mut().insert(
            "sec-websocket-protocol",
            protocols
                .join(", ")
                .parse()
                .map_err(|_| Error::type_error("Invalid WebSocket protocols"))?,
        );
    }
    let connector = if request.uri().scheme_str() == Some("wss") {
        Connector::Rustls(tuki_tls::default_client_config()?)
    } else {
        Connector::Plain
    };
    start(
        ctx,
        callback,
        true,
        async move {
            let (stream, response) =
                connect_async_tls_with_config(request, Some(config()), true, Some(connector))
                    .await
                    .map_err(|e| e.to_string())?;
            let protocol = response
                .headers()
                .get("sec-websocket-protocol")
                .map(|value| value.to_str().map(str::to_owned))
                .transpose()
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            if !protocol.is_empty() && !protocols.contains(&protocol)
                || protocol.is_empty() && !protocols.is_empty()
            {
                return Err("Invalid negotiated WebSocket protocol".into());
            }
            if response.headers().contains_key("sec-websocket-extensions") {
                return Err("Unsupported WebSocket extension".into());
            }
            Ok((stream, protocol))
        },
        std::future::pending(),
    )
}

#[op]
pub fn websocket_send<'js>(
    ctx: Ctx<'js>,
    socket: NativeObject<'js, Socket>,
    data: Value<'js>,
) -> Result<i64> {
    use tuki_core::values::FromJs;
    let message = if let Some(text) = data.as_string() {
        Message::text(text)
    } else {
        Message::binary(Bytes::from_js(ctx, data)?.0)
    };
    let size = message.len();
    let socket = socket.borrow()?;
    if socket
        .buffered
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |size_now| {
            size_now
                .checked_add(size)
                .filter(|total| *total <= MAX_QUEUED)
        })
        .is_err()
    {
        return Ok(-1);
    }
    if socket
        .commands
        .try_send(Command::Data(message, size))
        .is_err()
    {
        // The transport may have ended and reset its counter.
        let _ = socket
            .buffered
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                Some(current.saturating_sub(size))
            });
        return Ok(-1);
    }
    Ok(size as i64)
}

#[op]
pub fn websocket_buffered(socket: NativeObject<'_, Socket>) -> Result<f64> {
    Ok(socket.borrow()?.buffered.load(Ordering::Relaxed) as f64)
}

#[op]
pub fn websocket_close(socket: NativeObject<'_, Socket>, code: u32, reason: String) -> Result<()> {
    let frame = if code == 0 {
        None
    } else {
        let code = u16::try_from(code).map_err(|_| Error::range_error("Invalid close code"))?;
        let code = CloseCode::from(code);
        if !code.is_allowed() || reason.len() > 123 {
            return Err(Error::range_error("Invalid WebSocket close frame"));
        }
        Some(CloseFrame {
            code,
            reason: reason.into(),
        })
    };
    let socket = socket.borrow()?;
    if socket.commands.try_send(Command::Close(frame)).is_err() {
        socket.abort.send_replace(true);
    }
    Ok(())
}

#[op]
pub fn websocket_abort(socket: NativeObject<'_, Socket>) -> Result<()> {
    socket.borrow()?.abort.send_replace(true);
    Ok(())
}
