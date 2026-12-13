//! TLS stream adapter for the same SocketHandle as plaintext TCP.
//! One bounded writer queue preserves synchronous partial-write semantics.
use super::*;
use tuki_tls::tokio_rustls::TlsStream;

enum Command {
    Write(Vec<u8>),
    Shutdown(oneshot::Sender<io::Result<()>>),
}
pub(super) struct SecureIo {
    pub control: socket2::Socket,
    reader: Mutex<ReadHalf<TlsStream<TcpStream>>>,
    writer: mpsc::Sender<Command>,
    error: watch::Receiver<Option<String>>,
}
fn broken() -> io::Error {
    io::ErrorKind::BrokenPipe.into()
}

impl SecureIo {
    pub async fn read(&self, bytes: &mut [u8]) -> io::Result<usize> {
        let mut errors = self.error.clone();
        let mut reader = self.reader.lock().await;
        tokio::select! {
            biased;
            result = async {
                loop {
                    if let Some(message) = errors.borrow_and_update().clone() { return Err(io::Error::other(message)); }
                    if errors.changed().await.is_err() { std::future::pending::<()>().await; }
                }
            } => result,
            result = reader.read(bytes) => result,
        }
    }
    pub fn write(&self, bytes: Vec<u8>) -> io::Result<u32> {
        let n = bytes.len() as u32;
        match self.writer.try_send(Command::Write(bytes)) {
            Ok(()) => Ok(n),
            Err(mpsc::error::TrySendError::Full(_)) => Ok(0),
            Err(mpsc::error::TrySendError::Closed(_)) => Err(broken()),
        }
    }
    pub async fn writable(&self) -> io::Result<bool> {
        let permit = self.writer.reserve().await.map_err(|_| broken())?;
        drop(permit);
        Ok(true)
    }
    pub async fn shutdown(&self) -> io::Result<()> {
        let (tx, rx) = oneshot::channel();
        self.writer
            .send(Command::Shutdown(tx))
            .await
            .map_err(|_| broken())?;
        rx.await.map_err(|_| broken())?
    }
}
pub(super) struct SecureConnected {
    pub stream: TlsStream<TcpStream>,
    pub verify: bool,
    pub servername: String,
    pub referenced: bool,
}
impl<'js> IntoJs<'js> for SecureConnected {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let (stream, state) = self.stream.get_ref();
        let local = stream
            .local_addr()
            .map_err(|e| Error::message(e.to_string()))?;
        let peer = stream
            .peer_addr()
            .map_err(|e| Error::message(e.to_string()))?;
        let control = SockRef::from(stream)
            .try_clone()
            .map_err(|e| Error::message(e.to_string()))?;
        let protocol = match state.protocol_version() {
            Some(tuki_tls::rustls::ProtocolVersion::TLSv1_2) => "TLSv1.2",
            Some(tuki_tls::rustls::ProtocolVersion::TLSv1_3) => "TLSv1.3",
            _ => "",
        };
        let cipher = state
            .negotiated_cipher_suite()
            .map(|s| format!("{:?}", s.suite()))
            .unwrap_or_default();
        let alpn = state
            .alpn_protocol()
            .map(|p| String::from_utf8_lossy(p).into_owned());
        let cert = state
            .peer_certificates()
            .and_then(|certs| certs.first())
            .map(|c| Bytes(c.as_ref().to_vec()));
        let authorized = self.verify && cert.is_some();
        let resumed = matches!(
            state.handshake_kind(),
            Some(tuki_tls::rustls::HandshakeKind::Resumed)
        );
        let name = match &self.stream {
            TlsStream::Server(stream) => stream
                .get_ref()
                .1
                .server_name()
                .map(str::to_owned)
                .unwrap_or_default(),
            _ => self.servername,
        };
        let metadata = tuki_core::values::Object::new(ctx)?;
        metadata.define("protocol", protocol)?;
        metadata.define("cipher", cipher)?;
        metadata.define("alpn", alpn)?;
        metadata.define("servername", name)?;
        metadata.define("authorized", authorized)?;
        metadata.define("resumed", resumed)?;
        metadata.define("peerCertificate", cert)?;
        let (reader, mut writer) = tokio::io::split(self.stream);
        let (tx, mut rx) = mpsc::channel(1);
        let (error_tx, error_rx) = watch::channel(None);
        let (closed, mut cancel) = watch::channel(false);
        // A single writer owns ordered writes and close_notify. The cancellation
        // signal interrupts a blocked write even if the peer stops reading.
        tokio::spawn(async move {
            let run = async {
                while let Some(command) = rx.recv().await {
                    match command {
                        Command::Write(bytes) => {
                            writer.write_all(&bytes).await?;
                            writer.flush().await?;
                        }
                        Command::Shutdown(done) => {
                            let result = writer.shutdown().await;
                            let _ = done.send(result);
                            break;
                        }
                    }
                }
                Ok::<(), io::Error>(())
            };
            tokio::select! {
                biased;
                _=cancel.changed()=>{},
                result=run=>if let Err(error)=result {error_tx.send_replace(Some(error.to_string()));},
            }
        });
        let secure = SecureIo {
            control,
            reader: Mutex::new(reader),
            writer: tx,
            error: error_rx,
        };
        let handle = NativeObject::new(
            ctx,
            SocketHandle {
                stream: None,
                secure: Some(Arc::new(secure)),
                closed,
                hold: None,
                referenced: self.referenced,
            },
        )?;
        vec![
            handle.into_js(ctx)?,
            address(ctx, local)?,
            address(ctx, peer)?,
            metadata.into_js(ctx)?,
        ]
        .into_js(ctx)
    }
}
