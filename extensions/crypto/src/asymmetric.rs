//! RSA, ECDSA and Ed25519 keys for `node:crypto`, backed by the RustCrypto implementations.
//!
//! Errors carry the Node error code that `node:crypto` reports for the same failure.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer as _, Verifier as _};
use getrandom::SysRng;
use md5::Md5;
use rsa::hazmat::{rsa_decrypt_and_check, rsa_encrypt};
use rsa::pkcs1::{
    DecodeRsaPrivateKey, DecodeRsaPublicKey, EncodeRsaPrivateKey, EncodeRsaPublicKey,
};
use rsa::pkcs8::der::pem::{self, LineEnding};
use rsa::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use rsa::traits::{PrivateKeyParts, PublicKeyParts};
use rsa::{
    BoxedUint, Oaep, Pkcs1v15Encrypt, Pkcs1v15Sign, PrivateKey as RsaPrivateKey, Pss,
    PublicKey as RsaPublicKey,
};
use sha1::Sha1;
use sha2::{Sha256, Sha384, Sha512};
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519StaticSecret};

use crate::digest::Algorithm;

#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl Error {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// Node reports undecodable key material with this OpenSSL decoder error.
    fn unsupported() -> Self {
        Self::new("ERR_OSSL_UNSUPPORTED", "DECODER routines::unsupported")
    }

    fn invalid_jwk(kind: &str) -> Self {
        Self::new("ERR_CRYPTO_INVALID_JWK", format!("Invalid JWK {kind} key"))
    }

    fn failed(message: impl Into<String>) -> Self {
        Self::new("ERR_CRYPTO_OPERATION_FAILED", message)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Curve {
    P256,
    P384,
    P521,
}

impl Curve {
    /// Accepts the OpenSSL, SECG and NIST names that Node accepts.
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "prime256v1" | "secp256r1" | "P-256" => Some(Self::P256),
            "secp384r1" | "P-384" => Some(Self::P384),
            "secp521r1" | "P-521" => Some(Self::P521),
            _ => None,
        }
    }

    /// The OpenSSL name, which Node reports as `namedCurve`.
    pub fn openssl_name(self) -> &'static str {
        match self {
            Self::P256 => "prime256v1",
            Self::P384 => "secp384r1",
            Self::P521 => "secp521r1",
        }
    }

    fn jwk_name(self) -> &'static str {
        match self {
            Self::P256 => "P-256",
            Self::P384 => "P-384",
            Self::P521 => "P-521",
        }
    }
}

#[derive(Clone, Copy)]
pub enum EcPublic {
    P256(p256::PublicKey),
    P384(p384::PublicKey),
    P521(p521::PublicKey),
}

pub enum EcPrivate {
    P256(p256::SecretKey),
    P384(p384::SecretKey),
    P521(p521::SecretKey),
}

/// Runs `$body` with `$key` bound to the curve-specific key and `$curve` naming the curve
/// crate, so one expression covers every supported curve.
macro_rules! with_curve {
    ($value:expr, $kind:ident, |$key:ident, $curve:ident| $body:expr) => {
        match $value {
            $kind::P256($key) => {
                #[allow(unused_imports, reason = "not every body names the curve crate")]
                use p256 as $curve;
                $body
            }
            $kind::P384($key) => {
                #[allow(unused_imports, reason = "not every body names the curve crate")]
                use p384 as $curve;
                $body
            }
            $kind::P521($key) => {
                #[allow(unused_imports, reason = "not every body names the curve crate")]
                use p521 as $curve;
                $body
            }
        }
    };
}

/// Runs `$body` with `$digest` naming the RustCrypto type for a digest algorithm.
macro_rules! with_digest {
    ($algorithm:expr, |$digest:ident| $body:expr) => {
        match $algorithm {
            Algorithm::Md5 => {
                type $digest = Md5;
                $body
            }
            Algorithm::Sha1 => {
                type $digest = Sha1;
                $body
            }
            Algorithm::Sha256 => {
                type $digest = Sha256;
                $body
            }
            Algorithm::Sha384 => {
                type $digest = Sha384;
                $body
            }
            Algorithm::Sha512 => {
                type $digest = Sha512;
                $body
            }
        }
    };
}

pub enum Key {
    RsaPublic(RsaPublicKey),
    RsaPrivate(Box<RsaPrivateKey>),
    EcPublic(EcPublic),
    EcPrivate(EcPrivate),
    Ed25519Public(ed25519_dalek::VerifyingKey),
    Ed25519Private(Box<ed25519_dalek::SigningKey>),
    X25519Public(X25519PublicKey),
    X25519Private(Box<X25519StaticSecret>),
}

/// DER and PEM encodings, named by Node's `type` option.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Spki,
    Pkcs1,
    Pkcs8,
    Sec1,
}

impl Encoding {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "spki" => Some(Self::Spki),
            "pkcs1" => Some(Self::Pkcs1),
            "pkcs8" => Some(Self::Pkcs8),
            "sec1" => Some(Self::Sec1),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignaturePadding {
    Pkcs1,
    Pss,
}

/// Node's `saltLength` option. The negative constants select a length from the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaltLength {
    /// `RSA_PSS_SALTLEN_DIGEST`: the digest's output length.
    Digest,
    /// `RSA_PSS_SALTLEN_MAX_SIGN` when signing, `RSA_PSS_SALTLEN_AUTO` when verifying.
    Max,
    Exact(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EncryptionPadding {
    Pkcs1,
    Oaep,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawEncryptionPadding {
    Pkcs1,
    None,
}

/// A JSON Web Key's members, decoded from base64url. Absent members are `None`.
#[derive(Default)]
pub struct Jwk {
    pub kty: String,
    pub crv: String,
    pub n: Option<Vec<u8>>,
    pub e: Option<Vec<u8>>,
    pub d: Option<Vec<u8>>,
    pub p: Option<Vec<u8>>,
    pub q: Option<Vec<u8>>,
    pub x: Option<Vec<u8>>,
    pub y: Option<Vec<u8>>,
}

fn base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn uint(bytes: &[u8]) -> BoxedUint {
    BoxedUint::from_be_slice_vartime(bytes)
}

fn pem_label(encoding: Encoding, private: bool) -> &'static str {
    match (encoding, private) {
        (Encoding::Spki, _) => "PUBLIC KEY",
        (Encoding::Pkcs1, false) => "RSA PUBLIC KEY",
        (Encoding::Pkcs1, true) => "RSA PRIVATE KEY",
        (Encoding::Pkcs8, _) => "PRIVATE KEY",
        (Encoding::Sec1, _) => "EC PRIVATE KEY",
    }
}

/// The first PEM block in `text`. OpenSSL ignores text around it, and so does Node.
fn pem_block(text: &str) -> Option<&str> {
    let start = text.find("-----BEGIN ")?;
    let rest = &text[start..];
    let end_marker = rest.find("-----END ")?;
    let after_end = &rest[end_marker + "-----END ".len()..];
    let close = after_end.find("-----")?;
    let end = start + end_marker + "-----END ".len() + close + "-----".len();

    Some(&text[start..end])
}

impl Key {
    pub fn is_private(&self) -> bool {
        matches!(
            self,
            Self::RsaPrivate(_)
                | Self::EcPrivate(_)
                | Self::Ed25519Private(_)
                | Self::X25519Private(_)
        )
    }

    /// Node's `asymmetricKeyType`.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::RsaPublic(_) | Self::RsaPrivate(_) => "rsa",
            Self::EcPublic(_) | Self::EcPrivate(_) => "ec",
            Self::Ed25519Public(_) | Self::Ed25519Private(_) => "ed25519",
            Self::X25519Public(_) | Self::X25519Private(_) => "x25519",
        }
    }

    pub fn curve(&self) -> Option<Curve> {
        let curve = match self {
            Self::EcPublic(key) => match key {
                EcPublic::P256(_) => Curve::P256,
                EcPublic::P384(_) => Curve::P384,
                EcPublic::P521(_) => Curve::P521,
            },
            Self::EcPrivate(key) => match key {
                EcPrivate::P256(_) => Curve::P256,
                EcPrivate::P384(_) => Curve::P384,
                EcPrivate::P521(_) => Curve::P521,
            },
            _ => return None,
        };

        Some(curve)
    }

    fn rsa_public(&self) -> Option<&RsaPublicKey> {
        match self {
            Self::RsaPublic(key) => Some(key),
            Self::RsaPrivate(key) => Some(key.as_public_key()),
            _ => None,
        }
    }

    /// The modulus length in bits and the public exponent of an RSA key.
    pub fn rsa_details(&self) -> Option<(u32, Vec<u8>)> {
        let key = self.rsa_public()?;

        Some((key.n().bit_width_vartime(), key.e_bytes().into_vec()))
    }

    pub fn public(&self) -> Key {
        match self {
            Self::RsaPublic(key) => Self::RsaPublic(key.clone()),
            Self::RsaPrivate(key) => Self::RsaPublic(key.to_public_key()),
            Self::EcPublic(key) => Self::EcPublic(*key),
            Self::EcPrivate(key) => Self::EcPublic(with_curve!(key, EcPrivate, |key, curve| {
                let public: curve::PublicKey = key.public_key();

                EcPublic::from(public)
            })),
            Self::Ed25519Public(key) => Self::Ed25519Public(*key),
            Self::Ed25519Private(key) => Self::Ed25519Public(key.verifying_key()),
            Self::X25519Public(key) => Self::X25519Public(*key),
            Self::X25519Private(key) => {
                let secret = X25519StaticSecret::from(key.to_bytes());
                Self::X25519Public(X25519PublicKey::from(&secret))
            }
        }
    }

    pub fn from_spki(der: &[u8]) -> Result<Self> {
        if let Ok(key) = RsaPublicKey::from_public_key_der(der) {
            return Ok(Self::RsaPublic(key));
        }

        if let Ok(key) = p256::PublicKey::from_public_key_der(der) {
            return Ok(Self::EcPublic(EcPublic::P256(key)));
        }

        if let Ok(key) = p384::PublicKey::from_public_key_der(der) {
            return Ok(Self::EcPublic(EcPublic::P384(key)));
        }

        if let Ok(key) = p521::PublicKey::from_public_key_der(der) {
            return Ok(Self::EcPublic(EcPublic::P521(key)));
        }

        if let Ok(key) = ed25519_dalek::VerifyingKey::from_public_key_der(der) {
            return Ok(Self::Ed25519Public(key));
        }

        parse_x25519_spki(der)
            .map(Self::X25519Public)
            .ok_or_else(Error::unsupported)
    }

    pub fn from_pkcs8(der: &[u8]) -> Result<Self> {
        if let Ok(key) = RsaPrivateKey::from_pkcs8_der(der) {
            return Ok(Self::RsaPrivate(Box::new(key)));
        }

        if let Ok(key) = p256::SecretKey::from_pkcs8_der(der) {
            return Ok(Self::EcPrivate(EcPrivate::P256(key)));
        }

        if let Ok(key) = p384::SecretKey::from_pkcs8_der(der) {
            return Ok(Self::EcPrivate(EcPrivate::P384(key)));
        }

        if let Ok(key) = p521::SecretKey::from_pkcs8_der(der) {
            return Ok(Self::EcPrivate(EcPrivate::P521(key)));
        }

        if let Ok(key) = ed25519_dalek::SigningKey::from_pkcs8_der(der) {
            return Ok(Self::Ed25519Private(Box::new(key)));
        }

        parse_x25519_pkcs8(der)
            .map(|key| Self::X25519Private(Box::new(key)))
            .ok_or_else(Error::unsupported)
    }

    pub fn from_sec1(der: &[u8]) -> Result<Self> {
        if let Ok(key) = p256::SecretKey::from_sec1_der(der) {
            return Ok(Self::EcPrivate(EcPrivate::P256(key)));
        }

        if let Ok(key) = p384::SecretKey::from_sec1_der(der) {
            return Ok(Self::EcPrivate(EcPrivate::P384(key)));
        }

        p521::SecretKey::from_sec1_der(der)
            .map(|key| Self::EcPrivate(EcPrivate::P521(key)))
            .map_err(|_| Error::unsupported())
    }

    /// Decode DER in the given encoding. `private` selects between the PKCS#1 key types.
    pub fn from_der(der: &[u8], encoding: Encoding, private: bool) -> Result<Self> {
        match (encoding, private) {
            (Encoding::Spki, _) => Self::from_spki(der),
            (Encoding::Pkcs1, false) => RsaPublicKey::from_pkcs1_der(der)
                .map(Self::RsaPublic)
                .map_err(|_| Error::unsupported()),
            (Encoding::Pkcs1, true) => RsaPrivateKey::from_pkcs1_der(der)
                .map(|key| Self::RsaPrivate(Box::new(key)))
                .map_err(|_| Error::unsupported()),
            (Encoding::Pkcs8, _) => Self::from_pkcs8(der),
            (Encoding::Sec1, _) => Self::from_sec1(der),
        }
    }

    /// Decode the first PEM block in `text`, choosing the encoding from its label.
    pub fn from_pem(text: &str) -> Result<Self> {
        let block = pem_block(text).ok_or_else(Error::unsupported)?;
        let (label, der) = pem::decode_vec(block.as_bytes()).map_err(|_| Error::unsupported())?;

        match label {
            "PUBLIC KEY" => Self::from_spki(&der),
            "RSA PUBLIC KEY" => Self::from_der(&der, Encoding::Pkcs1, false),
            "PRIVATE KEY" => Self::from_pkcs8(&der),
            "RSA PRIVATE KEY" => Self::from_der(&der, Encoding::Pkcs1, true),
            "EC PRIVATE KEY" => Self::from_sec1(&der),
            "ENCRYPTED PRIVATE KEY" => Err(Error::new(
                "ERR_NOT_IMPLEMENTED",
                "Encrypted private keys are not supported",
            )),
            "CERTIFICATE" => {
                let spki = crate::x509::public_key_spki(&der).ok_or_else(Error::unsupported)?;
                Self::from_spki(&spki)
            }
            _ => Err(Error::unsupported()),
        }
    }

    pub fn from_jwk(jwk: &Jwk) -> Result<Self> {
        match jwk.kty.as_str() {
            "RSA" => rsa_from_jwk(jwk),
            "EC" => ec_from_jwk(jwk),
            "OKP" => okp_from_jwk(jwk),
            _ => Err(Error::new(
                "ERR_CRYPTO_INVALID_JWK",
                "Invalid JWK \"kty\" Parameter",
            )),
        }
    }

    pub fn to_der(&self, encoding: Encoding) -> Result<Vec<u8>> {
        let incompatible = || {
            Error::new(
                "ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS",
                "The selected key encoding is incompatible with the key type",
            )
        };

        let der = match (self, encoding) {
            (Self::RsaPublic(key), Encoding::Spki) => {
                key.to_public_key_der().map_err(encode_failed)?.into_vec()
            }
            (Self::RsaPublic(key), Encoding::Pkcs1) => {
                key.to_pkcs1_der().map_err(encode_failed)?.into_vec()
            }
            (Self::RsaPrivate(key), Encoding::Pkcs8) => key
                .to_pkcs8_der()
                .map_err(encode_failed)?
                .as_bytes()
                .to_vec(),
            (Self::RsaPrivate(key), Encoding::Pkcs1) => key
                .to_pkcs1_der()
                .map_err(encode_failed)?
                .as_bytes()
                .to_vec(),
            (Self::EcPublic(key), Encoding::Spki) => with_curve!(key, EcPublic, |key, curve| {
                key.to_public_key_der().map_err(encode_failed)?.into_vec()
            }),
            (Self::EcPrivate(key), Encoding::Pkcs8) => with_curve!(key, EcPrivate, |key, curve| {
                key.to_pkcs8_der()
                    .map_err(encode_failed)?
                    .as_bytes()
                    .to_vec()
            }),
            (Self::EcPrivate(key), Encoding::Sec1) => with_curve!(key, EcPrivate, |key, curve| {
                key.to_sec1_der().map_err(encode_failed)?.to_vec()
            }),
            (Self::Ed25519Public(key), Encoding::Spki) => {
                key.to_public_key_der().map_err(encode_failed)?.into_vec()
            }
            (Self::Ed25519Private(key), Encoding::Pkcs8) => {
                // OpenSSL writes version 1 PKCS#8 without the public key, so Node's output
                // differs from ed25519-dalek's default version 2 encoding.
                let keypair = ed25519_dalek::pkcs8::KeypairBytes {
                    secret_key: key.to_bytes(),
                    public_key: None,
                };

                keypair
                    .to_pkcs8_der()
                    .map_err(encode_failed)?
                    .as_bytes()
                    .to_vec()
            }
            (Self::X25519Public(key), Encoding::Spki) => {
                let mut der = X25519_SPKI_PREFIX.to_vec();
                der.extend_from_slice(key.as_bytes());
                der
            }
            (Self::X25519Private(key), Encoding::Pkcs8) => {
                let mut der = X25519_PKCS8_PREFIX.to_vec();
                der.extend_from_slice(&key.to_bytes());
                der
            }
            _ => return Err(incompatible()),
        };

        Ok(der)
    }

    pub fn to_pem(&self, encoding: Encoding) -> Result<String> {
        let der = zeroize::Zeroizing::new(self.to_der(encoding)?);
        let label = pem_label(encoding, self.is_private());

        pem::encode_string(label, LineEnding::LF, &der)
            .map_err(|_| Error::failed("Failed to encode the key"))
    }

    /// JWK members in the order Node exports them.
    pub fn to_jwk(&self) -> Result<Vec<(&'static str, String)>> {
        let mut members = Vec::new();

        match self {
            Self::RsaPublic(_) | Self::RsaPrivate(_) => {
                let public = self.rsa_public().ok_or_else(|| Error::invalid_jwk("RSA"))?;

                members.push(("kty", "RSA".to_owned()));
                members.push(("n", base64url(&public.n_bytes())));
                members.push(("e", base64url(&public.e_bytes())));

                if let Self::RsaPrivate(key) = self {
                    rsa_private_jwk(key, &mut members)?;
                }
            }
            Self::EcPublic(_) | Self::EcPrivate(_) => {
                let curve = self.curve().ok_or_else(|| Error::invalid_jwk("EC"))?;
                let (x, y) = ec_coordinates(&self.public())?;

                members.push(("kty", "EC".to_owned()));
                members.push(("x", base64url(&x)));
                members.push(("y", base64url(&y)));
                members.push(("crv", curve.jwk_name().to_owned()));

                if let Self::EcPrivate(key) = self {
                    let d = with_curve!(key, EcPrivate, |key, _curve| key.to_bytes().to_vec());

                    members.push(("d", base64url(&d)));
                }
            }
            Self::Ed25519Public(key) => {
                members.push(("kty", "OKP".to_owned()));
                members.push(("crv", "Ed25519".to_owned()));
                members.push(("x", base64url(key.as_bytes())));
            }
            Self::Ed25519Private(key) => {
                members.push(("kty", "OKP".to_owned()));
                members.push(("crv", "Ed25519".to_owned()));
                members.push(("x", base64url(key.verifying_key().as_bytes())));
                members.push(("d", base64url(key.as_bytes())));
            }
            Self::X25519Public(key) => {
                members.push(("kty", "OKP".to_owned()));
                members.push(("crv", "X25519".to_owned()));
                members.push(("x", base64url(key.as_bytes())));
            }
            Self::X25519Private(key) => {
                let secret = X25519StaticSecret::from(key.to_bytes());
                let public = X25519PublicKey::from(&secret);

                members.push(("kty", "OKP".to_owned()));
                members.push(("crv", "X25519".to_owned()));
                members.push(("x", base64url(public.as_bytes())));
                members.push(("d", base64url(&key.to_bytes())));
            }
        }

        Ok(members)
    }

    /// Whether two keys hold the same key material.
    pub fn same_as(&self, other: &Key) -> bool {
        if self.is_private() != other.is_private() || self.kind() != other.kind() {
            return false;
        }

        let encoding = if self.is_private() {
            Encoding::Pkcs8
        } else {
            Encoding::Spki
        };

        match (self.to_der(encoding), other.to_der(encoding)) {
            (Ok(left), Ok(right)) => crate::digest::constant_time_eq(&left, &right),
            _ => false,
        }
    }

    /// Sign `data`. Without a digest, RSA and ECDSA use SHA-256 as OpenSSL does, and
    /// Ed25519 signs the message itself.
    pub fn sign(
        &self,
        digest: Option<Algorithm>,
        data: &[u8],
        padding: SignaturePadding,
        salt: SaltLength,
        p1363: bool,
    ) -> Result<Vec<u8>> {
        match self {
            Self::RsaPrivate(key) => {
                let digest = digest.unwrap_or(Algorithm::Sha256);
                let hash = digest.digest(data);

                rsa_sign(key, digest, &hash, padding, salt)
            }
            Self::EcPrivate(key) => {
                let hash = digest.unwrap_or(Algorithm::Sha256).digest(data);

                ec_sign(key, &hash, p1363)
            }
            Self::Ed25519Private(key) => {
                if digest.is_some() {
                    return Err(invalid_digest());
                }

                Ok(key.sign(data).to_bytes().to_vec())
            }
            _ => Err(Error::new(
                "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
                "Invalid key object type public, expected private.",
            )),
        }
    }

    /// Verify a signature. A malformed signature is reported as not matching.
    pub fn verify(
        &self,
        digest: Option<Algorithm>,
        data: &[u8],
        signature: &[u8],
        padding: SignaturePadding,
        salt: SaltLength,
        p1363: bool,
    ) -> Result<bool> {
        match self.public() {
            Self::RsaPublic(key) => {
                let digest = digest.unwrap_or(Algorithm::Sha256);
                let hash = digest.digest(data);

                Ok(rsa_verify(&key, digest, &hash, signature, padding, salt))
            }
            Self::EcPublic(key) => {
                let hash = digest.unwrap_or(Algorithm::Sha256).digest(data);

                Ok(ec_verify(&key, &hash, signature, p1363))
            }
            Self::Ed25519Public(key) => {
                if digest.is_some() {
                    return Err(invalid_digest());
                }

                let Ok(signature) = ed25519_dalek::Signature::from_slice(signature) else {
                    return Ok(false);
                };

                Ok(key.verify(data, &signature).is_ok())
            }
            // `public()` always returns a public key.
            _ => Ok(false),
        }
    }

    pub fn encrypt(
        &self,
        data: &[u8],
        padding: EncryptionPadding,
        oaep_digest: Algorithm,
        label: &[u8],
    ) -> Result<Vec<u8>> {
        let key = self.rsa_public().ok_or_else(rsa_only)?;
        let mut rng = SysRng;
        let result = match padding {
            EncryptionPadding::Pkcs1 => key.encrypt(&mut rng, Pkcs1v15Encrypt, data),
            EncryptionPadding::Oaep => with_digest!(oaep_digest, |D| key.encrypt(
                &mut rng,
                Oaep::<D>::new_with_label(label),
                data
            )),
        };

        result.map_err(|error| Error::failed(format!("Encryption failed: {error}")))
    }

    pub fn decrypt(
        &self,
        data: &[u8],
        padding: EncryptionPadding,
        oaep_digest: Algorithm,
        label: &[u8],
    ) -> Result<Vec<u8>> {
        let Self::RsaPrivate(key) = self else {
            return Err(rsa_only());
        };
        let mut rng = SysRng;
        let result = match padding {
            EncryptionPadding::Pkcs1 => key.decrypt_blinded(&mut rng, Pkcs1v15Encrypt, data),
            EncryptionPadding::Oaep => with_digest!(oaep_digest, |D| key.decrypt_blinded(
                &mut rng,
                Oaep::<D>::new_with_label(label),
                data
            )),
        };

        result.map_err(|_| Error::new("ERR_OSSL_RSA_OAEP_DECODING_ERROR", "oaep decoding error"))
    }

    /// Raw RSA private-key operation with PKCS#1 v1.5 type 1 padding or no padding.
    pub fn private_encrypt(&self, data: &[u8], padding: RawEncryptionPadding) -> Result<Vec<u8>> {
        let Self::RsaPrivate(key) = self else {
            return Err(Error::new(
                "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
                "This operation requires an RSA private key",
            ));
        };
        let k = key.size();

        match padding {
            RawEncryptionPadding::Pkcs1 => {
                if k < 11 || data.len() > k - 11 {
                    return Err(data_too_large());
                }

                let mut em = vec![0u8; k];
                em[1] = 1;
                let start = 2;
                let end = k - data.len() - 1;
                em[start..end].fill(0xff);
                em[end] = 0;
                em[end + 1..].copy_from_slice(data);
                let value = boxed_uint(&em, key.n().bits_precision())?;
                let output = rsa_decrypt_and_check(key.as_ref(), Some(&mut SysRng), &value)
                    .map_err(|_| data_too_large())?;

                i2osp(&output, k)
            }
            RawEncryptionPadding::None => {
                if data.len() != k {
                    return Err(if data.len() > k {
                        data_too_large()
                    } else {
                        data_too_small()
                    });
                }

                let value = boxed_uint(data, key.n().bits_precision())?;
                if value >= *key.n().as_ref() {
                    return Err(data_too_large_for_modulus());
                }

                let output = rsa_decrypt_and_check(key.as_ref(), Some(&mut SysRng), &value)
                    .map_err(|_| data_too_large_for_modulus())?;

                i2osp(&output, k)
            }
        }
    }

    /// Raw RSA public-key operation used by `publicDecrypt()`.
    pub fn public_decrypt(&self, data: &[u8], padding: RawEncryptionPadding) -> Result<Vec<u8>> {
        let key = self.rsa_public().ok_or_else(rsa_only)?;
        let k = key.size();

        match padding {
            RawEncryptionPadding::None => {
                if data.len() > k {
                    return Err(data_greater_than_mod_len());
                }

                let value = boxed_uint(data, key.n().bits_precision())?;
                if value >= *key.n().as_ref() {
                    return Err(data_too_large_for_modulus());
                }

                let output =
                    rsa_encrypt(key, &value).map_err(|_| Error::failed("RSA operation failed"))?;

                i2osp(&output, k)
            }
            RawEncryptionPadding::Pkcs1 => {
                if data.len() > k {
                    return Err(data_greater_than_mod_len());
                }

                let value = boxed_uint(data, key.n().bits_precision())?;
                if value >= *key.n().as_ref() {
                    return Err(data_too_large_for_modulus());
                }

                let output = rsa_encrypt(key, &value).map_err(|_| block_type_not_01())?;
                let em = i2osp(&output, k)?;

                if em.first().copied() != Some(0) {
                    return Err(invalid_padding());
                }

                if em.get(1).copied() != Some(1) {
                    return Err(block_type_not_01());
                }

                // Scan the whole block with masks so malformed padding is rejected like
                // OpenSSL's RSA_padding_check_PKCS1_type_1 without stopping early.
                let mut seen_zero = 0u8;
                let mut separator = 0usize;
                let mut bad_header = 0u8;

                for (offset, &byte) in em.iter().enumerate().skip(2) {
                    let is_zero = equal_mask(byte, 0);
                    let is_ff = equal_mask(byte, 0xff);
                    let before_zero = 1 ^ seen_zero;
                    let first_zero = before_zero & is_zero;
                    let select = 0usize.wrapping_sub(first_zero as usize);

                    separator = (separator & !select) | (offset & select);
                    bad_header |= before_zero & (1 ^ is_zero) & (1 ^ is_ff);
                    seen_zero |= is_zero;
                }

                if bad_header != 0 {
                    return Err(bad_fixed_header());
                }

                if seen_zero == 0 {
                    return Err(null_before_block_missing());
                }

                if separator < 10 {
                    return Err(bad_pad_byte_count());
                }

                Ok(em[separator + 1..].to_vec())
            }
        }
    }

    /// X25519 or ECDH shared secret between a private key and the other party's public key.
    pub fn diffie_hellman(&self, other: &Key) -> Result<Vec<u8>> {
        if self.kind() != other.kind() {
            return Err(Error::new(
                "ERR_CRYPTO_INCOMPATIBLE_KEY",
                format!(
                    "Incompatible key types for Diffie-Hellman: {} and {}",
                    self.kind(),
                    other.kind()
                ),
            ));
        }

        let other_owned;
        let other = if other.is_private() {
            other_owned = other.public();
            &other_owned
        } else {
            other
        };

        match (self, other) {
            (Self::EcPrivate(EcPrivate::P256(key)), Self::EcPublic(EcPublic::P256(public))) => {
                let shared = p256::elliptic_curve::ecdh::diffie_hellman(
                    key.to_nonzero_scalar(),
                    public.as_affine(),
                );
                Ok(shared.raw_secret_bytes().as_slice().to_vec())
            }
            (Self::EcPrivate(EcPrivate::P384(key)), Self::EcPublic(EcPublic::P384(public))) => {
                let shared = p384::elliptic_curve::ecdh::diffie_hellman(
                    key.to_nonzero_scalar(),
                    public.as_affine(),
                );
                Ok(shared.raw_secret_bytes().as_slice().to_vec())
            }
            (Self::EcPrivate(EcPrivate::P521(key)), Self::EcPublic(EcPublic::P521(public))) => {
                let shared = p521::elliptic_curve::ecdh::diffie_hellman(
                    key.to_nonzero_scalar(),
                    public.as_affine(),
                );
                Ok(shared.raw_secret_bytes().as_slice().to_vec())
            }
            (Self::EcPrivate(_), _) => Err(incompatible_keys(self.kind(), other.kind())),
            (Self::X25519Private(key), other) => {
                let public = match other {
                    Self::X25519Public(public) => *public,
                    Self::X25519Private(other) => {
                        let secret = X25519StaticSecret::from(other.to_bytes());
                        X25519PublicKey::from(&secret)
                    }
                    _ => return Err(incompatible_keys(self.kind(), other.kind())),
                };
                let secret = X25519StaticSecret::from(key.to_bytes());
                let shared = secret.diffie_hellman(&public);

                if !shared.was_contributory() {
                    return Err(Error::new(
                        "ERR_OSSL_FAILED_DURING_DERIVATION",
                        "error:1C8000A4:Provider routines::failed during derivation",
                    ));
                }

                Ok(shared.to_bytes().to_vec())
            }
            _ => Err(Error::new(
                "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
                "Invalid key object type",
            )),
        }
    }

    pub fn generate_x25519() -> Result<Self> {
        let mut seed = zeroize::Zeroizing::new([0u8; 32]);

        getrandom::fill(seed.as_mut()).map_err(|_| Error::failed("Key generation failed"))?;

        Ok(Self::X25519Private(Box::new(X25519StaticSecret::from(
            *seed,
        ))))
    }

    pub fn generate_rsa(bits: usize, exponent: &[u8]) -> Result<Self> {
        RsaPrivateKey::new_with_exp(&mut SysRng, bits, uint(exponent))
            .map(|key| Self::RsaPrivate(Box::new(key)))
            .map_err(|error| Error::failed(format!("Key generation failed: {error}")))
    }

    pub fn generate_ec(curve: Curve) -> Result<Self> {
        use p256::elliptic_curve::Generate as _;

        let failed = |_| Error::failed("Key generation failed");
        let key = match curve {
            Curve::P256 => EcPrivate::P256(
                p256::SecretKey::try_generate_from_rng(&mut SysRng).map_err(failed)?,
            ),
            Curve::P384 => EcPrivate::P384(
                p384::SecretKey::try_generate_from_rng(&mut SysRng).map_err(failed)?,
            ),
            Curve::P521 => EcPrivate::P521(
                p521::SecretKey::try_generate_from_rng(&mut SysRng).map_err(failed)?,
            ),
        };

        Ok(Self::EcPrivate(key))
    }

    pub fn generate_ed25519() -> Result<Self> {
        let mut seed = zeroize::Zeroizing::new([0; 32]);

        getrandom::fill(seed.as_mut()).map_err(|_| Error::failed("Key generation failed"))?;

        Ok(Self::Ed25519Private(Box::new(
            ed25519_dalek::SigningKey::from_bytes(&seed),
        )))
    }
}

impl From<p256::PublicKey> for EcPublic {
    fn from(key: p256::PublicKey) -> Self {
        Self::P256(key)
    }
}

impl From<p384::PublicKey> for EcPublic {
    fn from(key: p384::PublicKey) -> Self {
        Self::P384(key)
    }
}

impl From<p521::PublicKey> for EcPublic {
    fn from(key: p521::PublicKey) -> Self {
        Self::P521(key)
    }
}

const X25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
];
const X25519_PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

fn parse_x25519_spki(der: &[u8]) -> Option<X25519PublicKey> {
    if der.len() != X25519_SPKI_PREFIX.len() + 32 || !der.starts_with(&X25519_SPKI_PREFIX) {
        return None;
    }

    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&der[X25519_SPKI_PREFIX.len()..]);

    Some(X25519PublicKey::from(bytes))
}

fn parse_x25519_pkcs8(der: &[u8]) -> Option<X25519StaticSecret> {
    if der.len() != X25519_PKCS8_PREFIX.len() + 32 || !der.starts_with(&X25519_PKCS8_PREFIX) {
        return None;
    }

    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&der[X25519_PKCS8_PREFIX.len()..]);

    Some(X25519StaticSecret::from(bytes))
}

fn boxed_uint(bytes: &[u8], precision: u32) -> Result<BoxedUint> {
    BoxedUint::from_be_slice(bytes, precision).map_err(|_| Error::failed("Invalid RSA integer"))
}

fn i2osp(value: &BoxedUint, len: usize) -> Result<Vec<u8>> {
    let bytes = value.to_be_bytes_trimmed_vartime();

    if bytes.len() > len {
        return Err(Error::failed("Invalid RSA integer"));
    }

    let mut output = vec![0u8; len];
    output[len - bytes.len()..].copy_from_slice(&bytes);

    Ok(output)
}

fn data_too_large() -> Error {
    Error::new(
        "ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_KEY_SIZE",
        "data too large for key size",
    )
}

fn data_too_small() -> Error {
    Error::new(
        "ERR_OSSL_RSA_DATA_TOO_SMALL_FOR_KEY_SIZE",
        "data too small for key size",
    )
}

fn data_greater_than_mod_len() -> Error {
    Error::new(
        "ERR_OSSL_RSA_DATA_GREATER_THAN_MOD_LEN",
        "data greater than mod len",
    )
}

fn data_too_large_for_modulus() -> Error {
    Error::new(
        "ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_MODULUS",
        "data too large for modulus",
    )
}

fn block_type_not_01() -> Error {
    Error::new("ERR_OSSL_RSA_BLOCK_TYPE_IS_NOT_01", "block type is not 01")
}

fn invalid_padding() -> Error {
    Error::new("ERR_OSSL_RSA_INVALID_PADDING", "invalid padding")
}

fn bad_fixed_header() -> Error {
    Error::new(
        "ERR_OSSL_RSA_BAD_FIXED_HEADER_DECRYPT",
        "bad fixed header decrypt",
    )
}

fn null_before_block_missing() -> Error {
    Error::new(
        "ERR_OSSL_RSA_NULL_BEFORE_BLOCK_MISSING",
        "null before block missing",
    )
}

fn bad_pad_byte_count() -> Error {
    Error::new("ERR_OSSL_RSA_BAD_PAD_BYTE_COUNT", "bad pad byte count")
}

fn equal_mask(value: u8, expected: u8) -> u8 {
    let difference = value ^ expected;
    let nonzero = (difference | difference.wrapping_neg()) >> 7;

    1 ^ nonzero
}

fn incompatible_keys(left: &str, right: &str) -> Error {
    Error::new(
        "ERR_CRYPTO_INCOMPATIBLE_KEY",
        format!("Incompatible key types for Diffie-Hellman: {left} and {right}"),
    )
}

fn encode_failed<E>(_: E) -> Error {
    Error::failed("Failed to encode the key")
}

fn invalid_digest() -> Error {
    Error::new(
        "ERR_OSSL_INVALID_DIGEST",
        "Provider routines::invalid digest",
    )
}

fn rsa_only() -> Error {
    Error::new(
        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
        "This operation requires an RSA key",
    )
}

fn rsa_private_jwk(key: &RsaPrivateKey, members: &mut Vec<(&'static str, String)>) -> Result<()> {
    let missing = || Error::invalid_jwk("RSA");
    let [p, q] = key.primes() else {
        return Err(missing());
    };
    let dp = key.dp().ok_or_else(missing)?;
    let dq = key.dq().ok_or_else(missing)?;
    let qi = key.crt_coefficient().ok_or_else(missing)?;

    members.push(("d", base64url(&key.d().to_be_bytes_trimmed_vartime())));
    members.push(("p", base64url(&p.to_be_bytes_trimmed_vartime())));
    members.push(("q", base64url(&q.to_be_bytes_trimmed_vartime())));
    members.push(("dp", base64url(&dp.to_be_bytes_trimmed_vartime())));
    members.push(("dq", base64url(&dq.to_be_bytes_trimmed_vartime())));
    members.push(("qi", base64url(&qi.to_be_bytes_trimmed_vartime())));

    Ok(())
}

fn rsa_from_jwk(jwk: &Jwk) -> Result<Key> {
    let invalid = || Error::invalid_jwk("RSA");
    let n = jwk.n.as_deref().ok_or_else(invalid)?;
    let e = jwk.e.as_deref().ok_or_else(invalid)?;

    let Some(d) = jwk.d.as_deref() else {
        return RsaPublicKey::new(uint(n), uint(e))
            .map(Key::RsaPublic)
            .map_err(|_| invalid());
    };

    // Without the primes, the key is rebuilt by recovering them from the exponents.
    let primes = match (jwk.p.as_deref(), jwk.q.as_deref()) {
        (Some(p), Some(q)) => vec![uint(p), uint(q)],
        _ => Vec::new(),
    };

    RsaPrivateKey::from_components(uint(n), uint(e), uint(d), primes)
        .map(|key| Key::RsaPrivate(Box::new(key)))
        .map_err(|_| invalid())
}

fn ec_from_jwk(jwk: &Jwk) -> Result<Key> {
    let invalid = || Error::invalid_jwk("EC");
    let curve = Curve::parse(&jwk.crv)
        .filter(|curve| curve.jwk_name() == jwk.crv)
        .ok_or_else(|| Error::new("ERR_CRYPTO_INVALID_JWK", "Unsupported JWK EC curve"))?;

    if let Some(d) = jwk.d.as_deref() {
        let key = match curve {
            Curve::P256 => EcPrivate::P256(p256::SecretKey::from_slice(d).map_err(|_| invalid())?),
            Curve::P384 => EcPrivate::P384(p384::SecretKey::from_slice(d).map_err(|_| invalid())?),
            Curve::P521 => EcPrivate::P521(p521::SecretKey::from_slice(d).map_err(|_| invalid())?),
        };

        return Ok(Key::EcPrivate(key));
    }

    let x = jwk.x.as_deref().ok_or_else(invalid)?;
    let y = jwk.y.as_deref().ok_or_else(invalid)?;
    let mut point = Vec::with_capacity(1 + x.len() + y.len());

    point.push(0x04);
    point.extend_from_slice(x);
    point.extend_from_slice(y);

    let key = match curve {
        Curve::P256 => {
            EcPublic::P256(p256::PublicKey::from_sec1_bytes(&point).map_err(|_| invalid())?)
        }
        Curve::P384 => {
            EcPublic::P384(p384::PublicKey::from_sec1_bytes(&point).map_err(|_| invalid())?)
        }
        Curve::P521 => {
            EcPublic::P521(p521::PublicKey::from_sec1_bytes(&point).map_err(|_| invalid())?)
        }
    };

    Ok(Key::EcPublic(key))
}

fn okp_from_jwk(jwk: &Jwk) -> Result<Key> {
    let invalid = || Error::invalid_jwk("OKP");

    if jwk.crv == "X25519" {
        if let Some(d) = jwk.d.as_deref() {
            let bytes: [u8; 32] = d.try_into().map_err(|_| invalid())?;

            return Ok(Key::X25519Private(Box::new(X25519StaticSecret::from(
                bytes,
            ))));
        }

        let bytes: [u8; 32] = jwk
            .x
            .as_deref()
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())?;

        return Ok(Key::X25519Public(X25519PublicKey::from(bytes)));
    }

    if jwk.crv != "Ed25519" {
        return Err(Error::new(
            "ERR_CRYPTO_INVALID_JWK",
            "Unsupported JWK OKP curve",
        ));
    }

    if let Some(d) = jwk.d.as_deref() {
        let seed: [u8; 32] = d.try_into().map_err(|_| invalid())?;

        return Ok(Key::Ed25519Private(Box::new(
            ed25519_dalek::SigningKey::from_bytes(&seed),
        )));
    }

    let x: [u8; 32] = jwk
        .x
        .as_deref()
        .ok_or_else(invalid)?
        .try_into()
        .map_err(|_| invalid())?;

    ed25519_dalek::VerifyingKey::from_bytes(&x)
        .map(Key::Ed25519Public)
        .map_err(|_| invalid())
}

/// The affine coordinates of an EC public key, padded to the field size.
fn ec_coordinates(key: &Key) -> Result<(Vec<u8>, Vec<u8>)> {
    use p256::elliptic_curve::sec1::ToSec1Point as _;

    let Key::EcPublic(key) = key else {
        return Err(Error::invalid_jwk("EC"));
    };
    let point = with_curve!(key, EcPublic, |key, curve| {
        key.to_sec1_point(false).as_bytes().to_vec()
    });
    let size = (point.len() - 1) / 2;

    Ok((point[1..=size].to_vec(), point[size + 1..].to_vec()))
}

fn rsa_sign(
    key: &RsaPrivateKey,
    digest: Algorithm,
    hash: &[u8],
    padding: SignaturePadding,
    salt: SaltLength,
) -> Result<Vec<u8>> {
    let mut rng = SysRng;
    let result = match padding {
        SignaturePadding::Pkcs1 => with_digest!(digest, |D| key.sign_with_rng(
            &mut rng,
            Pkcs1v15Sign::new::<D>(),
            hash
        )),
        SignaturePadding::Pss => {
            let salt = match salt {
                SaltLength::Digest => digest.output_len(),
                SaltLength::Exact(length) => length,
                SaltLength::Max => {
                    // RFC 8017 section 9.1.1: emLen - hLen - 2, where emLen fits modBits - 1.
                    let em_len = (key.n().bit_width_vartime() as usize - 1).div_ceil(8);

                    em_len
                        .checked_sub(digest.output_len() + 2)
                        .ok_or_else(|| Error::failed("The key is too small for this digest"))?
                }
            };

            with_digest!(digest, |D| key.sign_with_rng(
                &mut rng,
                Pss::<D>::new_with_salt(salt),
                hash
            ))
        }
    };

    result.map_err(|error| Error::failed(format!("Signing failed: {error}")))
}

fn rsa_verify(
    key: &RsaPublicKey,
    digest: Algorithm,
    hash: &[u8],
    signature: &[u8],
    padding: SignaturePadding,
    salt: SaltLength,
) -> bool {
    let result = match padding {
        SignaturePadding::Pkcs1 => {
            with_digest!(digest, |D| key.verify(
                Pkcs1v15Sign::new::<D>(),
                hash,
                signature
            ))
        }
        SignaturePadding::Pss => {
            let salt_len = match salt {
                SaltLength::Digest => Some(digest.output_len()),
                SaltLength::Exact(length) => Some(length),
                // RSA_PSS_SALTLEN_AUTO reads the salt length from the signature.
                SaltLength::Max => None,
            };

            with_digest!(digest, |D| {
                let mut scheme = Pss::<D>::new();

                scheme.salt_len = salt_len;
                key.verify(scheme, hash, signature)
            })
        }
    };

    result.is_ok()
}

fn ec_sign(key: &EcPrivate, hash: &[u8], p1363: bool) -> Result<Vec<u8>> {
    use p256::ecdsa::signature::hazmat::PrehashSigner as _;

    with_curve!(key, EcPrivate, |key, curve| {
        let signer = curve::ecdsa::SigningKey::from(key);
        let signature: curve::ecdsa::Signature = signer
            .sign_prehash(hash)
            .map_err(|error| Error::failed(format!("Signing failed: {error}")))?;

        if p1363 {
            Ok(signature.to_bytes().to_vec())
        } else {
            Ok(signature.to_der().as_bytes().to_vec())
        }
    })
}

fn ec_verify(key: &EcPublic, hash: &[u8], signature: &[u8], p1363: bool) -> bool {
    use p256::ecdsa::signature::hazmat::PrehashVerifier as _;

    with_curve!(key, EcPublic, |key, curve| {
        let verifier = curve::ecdsa::VerifyingKey::from(key);
        let parsed = if p1363 {
            curve::ecdsa::Signature::from_slice(signature)
        } else {
            curve::ecdsa::Signature::from_der(signature)
        };

        parsed.is_ok_and(|signature| verifier.verify_prehash(hash, &signature).is_ok())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rsa_keys_round_trip_through_every_encoding() {
        let key = Key::generate_rsa(1024, &[1, 0, 1]).unwrap();
        let public = key.public();

        for encoding in [Encoding::Pkcs8, Encoding::Pkcs1] {
            let der = key.to_der(encoding).unwrap();
            assert!(Key::from_der(&der, encoding, true).unwrap().same_as(&key));
        }

        for encoding in [Encoding::Spki, Encoding::Pkcs1] {
            let pem = public.to_pem(encoding).unwrap();
            assert!(Key::from_pem(&pem).unwrap().same_as(&public));
        }

        assert!(key.to_der(Encoding::Sec1).is_err());
    }

    #[test]
    fn signatures_verify_and_reject_changed_data() {
        let keys = [
            Key::generate_rsa(1024, &[1, 0, 1]).unwrap(),
            Key::generate_ec(Curve::P256).unwrap(),
            Key::generate_ec(Curve::P384).unwrap(),
            Key::generate_ec(Curve::P521).unwrap(),
            Key::generate_ed25519().unwrap(),
        ];

        for key in keys {
            let digest = (key.kind() != "ed25519").then_some(Algorithm::Sha256);
            let sign = |padding| {
                key.sign(digest, b"data", padding, SaltLength::Max, false)
                    .unwrap()
            };
            let paddings: &[SignaturePadding] = if key.kind() == "rsa" {
                &[SignaturePadding::Pkcs1, SignaturePadding::Pss]
            } else {
                &[SignaturePadding::Pkcs1]
            };

            for &padding in paddings {
                let signature = sign(padding);
                let public = key.public();

                assert!(
                    public
                        .verify(digest, b"data", &signature, padding, SaltLength::Max, false)
                        .unwrap()
                );
                assert!(
                    !public
                        .verify(digest, b"date", &signature, padding, SaltLength::Max, false)
                        .unwrap()
                );
            }
        }
    }

    #[test]
    fn jwk_export_and_import_preserve_the_key() {
        for key in [
            Key::generate_rsa(1024, &[1, 0, 1]).unwrap(),
            Key::generate_ec(Curve::P384).unwrap(),
            Key::generate_ed25519().unwrap(),
        ] {
            let members = key.to_jwk().unwrap();
            let get = |name: &str| {
                members
                    .iter()
                    .find(|(member, _)| *member == name)
                    .map(|(_, value)| URL_SAFE_NO_PAD.decode(value).unwrap())
            };
            let text = |name: &str| {
                members
                    .iter()
                    .find(|(member, _)| *member == name)
                    .map(|(_, value)| value.clone())
                    .unwrap_or_default()
            };
            let jwk = Jwk {
                kty: text("kty"),
                crv: text("crv"),
                n: get("n"),
                e: get("e"),
                d: get("d"),
                p: get("p"),
                q: get("q"),
                x: get("x"),
                y: get("y"),
            };

            assert!(Key::from_jwk(&jwk).unwrap().same_as(&key));
        }
    }

    #[test]
    fn pem_blocks_are_found_inside_surrounding_text() {
        let key = Key::generate_ec(Curve::P256).unwrap();
        let pem = key.to_pem(Encoding::Sec1).unwrap();
        let wrapped = format!("comment\n{pem}trailing text\n");

        assert!(Key::from_pem(&wrapped).unwrap().same_as(&key));
        assert_eq!(
            Key::from_pem("not a key").err().unwrap().code,
            "ERR_OSSL_UNSUPPORTED"
        );
    }
}
