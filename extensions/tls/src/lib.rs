//! Shared TLS policy and handshakes. No public Tuki TLS module.
use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, ServerConfig, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime, pem::PemObject},
    server::WebPkiClientVerifier,
};
use std::{
    io,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_rustls::{TlsAcceptor, TlsConnector, TlsStream};
use tuki_core::{
    extension, op,
    values::{Ctx, Error, NativeObject, Object, Result},
};

#[derive(Clone)]
pub enum Config {
    Client {
        config: Arc<ClientConfig>,
        verify: bool,
    },
    Server {
        config: Arc<ServerConfig>,
        verify: bool,
    },
}
impl Config {
    pub fn client(&self) -> Result<Arc<ClientConfig>> {
        match self {
            Self::Client { config, .. } => Ok(config.clone()),
            _ => Err(Error::type_error("Expected client TLS context")),
        }
    }
    pub fn server(&self) -> Result<Arc<ServerConfig>> {
        match self {
            Self::Server { config, .. } => Ok(config.clone()),
            _ => Err(Error::type_error("Expected server TLS context")),
        }
    }
    pub fn verifies_peer(&self) -> bool {
        match self {
            Self::Client { verify, .. } | Self::Server { verify, .. } => *verify,
        }
    }
}
fn invalid(message: impl std::fmt::Display) -> Error {
    Error::type_error(message.to_string())
}

// Ring remains intentional until all TLS consumers migrate to a PQ-capable provider.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}
fn certificates(pem: &str) -> Result<Vec<CertificateDer<'static>>> {
    let certs = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(invalid)?;
    if certs.is_empty() {
        return Err(invalid("No PEM certificates found"));
    }
    Ok(certs)
}
/// The certificates of the PEM file that `NODE_EXTRA_CA_CERTS` names. As in Node, they
/// extend the default roots, the file is read once per process, and a file that cannot
/// be loaded prints a warning and adds nothing.
pub fn extra_ca_certificates() -> &'static [CertificateDer<'static>] {
    static CERTIFICATES: OnceLock<Vec<CertificateDer<'static>>> = OnceLock::new();

    CERTIFICATES.get_or_init(load_extra_ca_certificates)
}

fn load_extra_ca_certificates() -> Vec<CertificateDer<'static>> {
    let Some(path) = std::env::var_os("NODE_EXTRA_CA_CERTS").filter(|path| !path.is_empty()) else {
        return Vec::new();
    };
    let loaded = std::fs::read(&path)
        .map_err(|error| error.to_string())
        .and_then(|pem| {
            CertificateDer::pem_slice_iter(&pem)
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())
        });

    match loaded {
        // Node also skips certificates that are not valid trust anchors.
        Ok(certificates) => certificates
            .into_iter()
            .filter(|certificate| RootCertStore::empty().add(certificate.clone()).is_ok())
            .collect(),
        Err(error) => {
            eprintln!(
                "Warning: Ignoring extra certs from `{}`, load failed: {error}",
                path.display()
            );
            Vec::new()
        }
    }
}

fn roots(ca: Option<String>) -> Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    if let Some(ca) = ca {
        for cert in certificates(&ca)? {
            roots.add(cert).map_err(invalid)?;
        }
    } else {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        roots.add_parsable_certificates(extra_ca_certificates().iter().cloned());
    }
    Ok(roots)
}
/// Verified client TLS configuration for protocols that do not negotiate ALPN.
pub fn default_client_config() -> Result<Arc<ClientConfig>> {
    let config = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(invalid)?
        .with_root_certificates(roots(None)?)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

fn identity(
    key: String,
    cert: String,
) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).map_err(invalid)?;
    Ok((certificates(&cert)?, key))
}
fn versions(min: String, max: String) -> Result<Vec<&'static rustls::SupportedProtocolVersion>> {
    let version = |v: &str| match v {
        "TLSv1.2" => Ok(2),
        "TLSv1.3" => Ok(3),
        _ => Err(invalid("Only TLSv1.2 and TLSv1.3 are supported")),
    };
    let min = version(&min)?;
    let max = version(&max)?;
    if min > max {
        return Err(invalid("minVersion exceeds maxVersion"));
    }
    let mut out = Vec::new();
    if max == 3 {
        out.push(&rustls::version::TLS13);
    }
    if min == 2 {
        out.push(&rustls::version::TLS12);
    }
    Ok(out)
}
fn protocols(options: &Object<'_>) -> Result<Vec<Vec<u8>>> {
    let protocols: Vec<String> = options.get("alpn")?;
    protocols
        .into_iter()
        .map(|p| {
            if p.is_empty() || p.len() > 255 {
                return Err(invalid("Invalid ALPN protocol length"));
            }
            Ok(p.into_bytes())
        })
        .collect()
}
/// Only certificate identity/chain validation is disabled by explicit opt-out.
/// Handshake proof-of-possession is still verified with the normal algorithms.
#[derive(Debug)]
struct Unverified(Arc<CryptoProvider>);
impl ServerCertVerifier for Unverified {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        msg: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(msg, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(
        &self,
        msg: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(msg, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
#[op]
fn tls_config<'js>(
    ctx: Ctx<'js>,
    options: Object<'js>,
    server: bool,
) -> Result<NativeObject<'js, Config>> {
    let ca: Option<String> = options.get("ca")?;
    let cert: Option<String> = options.get("cert")?;
    let key: Option<String> = options.get("key")?;
    let verify: bool = options.get("rejectUnauthorized")?;
    let request_cert: bool = options.get("requestCert")?;
    let versions = versions(options.get("minVersion")?, options.get("maxVersion")?)?;
    let alpn = protocols(&options)?;
    let provider = provider();
    let config = if server {
        if request_cert && !verify {
            return Err(invalid(
                "Optional unverified client certificates are not supported",
            ));
        }
        let builder = ServerConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&versions)
            .map_err(invalid)?;
        let builder = if request_cert {
            let verifier =
                WebPkiClientVerifier::builder_with_provider(Arc::new(roots(ca)?), provider)
                    .build()
                    .map_err(invalid)?;
            builder.with_client_cert_verifier(verifier)
        } else {
            builder.with_no_client_auth()
        };
        let (cert, key) = identity(
            key.ok_or_else(|| invalid("TLS server requires key"))?,
            cert.ok_or_else(|| invalid("TLS server requires cert"))?,
        )?;
        let mut config = builder.with_single_cert(cert, key).map_err(invalid)?;
        config.alpn_protocols = alpn;
        Config::Server {
            config: Arc::new(config),
            verify: request_cert,
        }
    } else {
        let builder = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&versions)
            .map_err(invalid)?;
        let builder = if verify {
            builder.with_root_certificates(roots(ca)?)
        } else {
            builder
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(Unverified(provider)))
        };
        let mut config = match (cert, key) {
            (Some(cert), Some(key)) => {
                let (cert, key) = identity(key, cert)?;
                builder.with_client_auth_cert(cert, key).map_err(invalid)?
            }
            (None, None) => builder.with_no_client_auth(),
            _ => return Err(invalid("TLS client identity requires both cert and key")),
        };
        config.alpn_protocols = alpn;
        Config::Client {
            config: Arc::new(config),
            verify,
        }
    };
    NativeObject::new(ctx, config)
}
pub async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    config: Config,
    servername: String,
    timeout_ms: u32,
) -> io::Result<TlsStream<S>> {
    let future = async move {
        match config {
            Config::Server { config, .. } => TlsAcceptor::from(config)
                .accept(stream)
                .await
                .map(TlsStream::Server),
            Config::Client { config, .. } => {
                let name = ServerName::try_from(servername).map_err(|_| {
                    io::Error::new(io::ErrorKind::InvalidInput, "Invalid TLS server name")
                })?;

                TlsConnector::from(config)
                    .connect(name, stream)
                    .await
                    .map(TlsStream::Client)
            }
        }
    };

    tokio::time::timeout(Duration::from_millis(u64::from(timeout_ms)), future)
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "TLS handshake timed out"))?
}

pub use rustls;
pub use tokio_rustls;

// Node reads NODE_EXTRA_CA_CERTS at startup, so a later change to the environment has
// no effect and a load failure is reported before user code runs.
fn initialize(_ctx: Ctx<'_>) -> Result<()> {
    extra_ca_certificates();

    Ok(())
}

extension! {
    name = "tls",
    state = initialize,
    dependencies = ["encoding"],
    grants = ["tcp", "http", "fetch", "node-tls", "node-http"],
    ops = [tls_config],
    modules = { tuki { Private "tls/private" => ts("private.ts"), } },
}
