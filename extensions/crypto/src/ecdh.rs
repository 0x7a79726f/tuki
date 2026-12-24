//! ECDH key agreement for `node:crypto` on NIST prime curves.

use p256::elliptic_curve::Generate as _;
use p256::elliptic_curve::sec1::ToSec1Point as _;
use tuki_core::bytes::with_bytes;
use tuki_core::op;
use tuki_core::values::{Ctx, Error, NativeObject, Result, Uint8Array};
use zeroize::Zeroizing;

use getrandom::SysRng;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Curve {
    P256,
    P384,
    P521,
}

impl Curve {
    fn parse(name: &str) -> Option<Self> {
        match name {
            "prime256v1" => Some(Self::P256),
            "secp384r1" => Some(Self::P384),
            "secp521r1" => Some(Self::P521),
            _ => None,
        }
    }

    fn field_size(self) -> usize {
        match self {
            Self::P256 => 32,
            Self::P384 => 48,
            Self::P521 => 66,
        }
    }
}

macro_rules! with_curve {
    ($curve:expr, |$module:ident| $body:expr) => {
        match $curve {
            Curve::P256 => {
                use p256 as $module;
                $body
            }
            Curve::P384 => {
                use p384 as $module;
                $body
            }
            Curve::P521 => {
                use p521 as $module;
                $body
            }
        }
    };
}

pub struct EcdhState {
    curve: Curve,
    private: Option<Zeroizing<Vec<u8>>>,
    public: Option<Vec<u8>>,
}

fn invalid_curve() -> Error {
    Error::type_error("Invalid EC curve name").with_code("ERR_CRYPTO_INVALID_CURVE")
}

fn operation_failed(message: &str) -> Error {
    Error::message(message).with_code("ERR_CRYPTO_OPERATION_FAILED")
}

fn invalid_public_key() -> Error {
    Error::message("Public key is not valid for specified curve")
        .with_code("ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY")
}

fn invalid_private_key() -> Error {
    Error::range_error("Private key is not valid for specified curve.")
        .with_code("ERR_CRYPTO_INVALID_KEYTYPE")
}

fn invalid_format(format: &str) -> Error {
    Error::type_error(format!("Invalid ECDH format: {format}"))
        .with_code("ERR_CRYPTO_ECDH_INVALID_FORMAT")
}

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

fn bytes<'js>(ctx: Ctx<'js>, data: Vec<u8>) -> Result<Uint8Array<'js>> {
    Uint8Array::new(ctx, &data)
}

fn parse_public(curve: Curve, input: &[u8]) -> Result<Vec<u8>> {
    let field = curve.field_size();
    let mut bytes = input.to_vec();

    if bytes.len() == 1 + 2 * field && (bytes[0] == 6 || bytes[0] == 7) {
        let expected = 6 + (bytes[bytes.len() - 1] & 1);

        if bytes[0] != expected {
            return Err(invalid_public_key());
        }

        bytes[0] = 4;
    } else if bytes.len() != 1 + 2 * field && bytes.len() != 1 + field {
        return Err(invalid_public_key());
    }

    with_curve!(curve, |module| {
        let public =
            module::PublicKey::from_sec1_bytes(&bytes).map_err(|_| invalid_public_key())?;

        Ok::<Vec<u8>, Error>(public.to_sec1_point(false).as_bytes().to_vec())
    })
}

fn encode_public(uncompressed: &[u8], format: &str) -> Result<Vec<u8>> {
    match format {
        "uncompressed" => Ok(uncompressed.to_vec()),
        "compressed" => {
            if uncompressed.is_empty() {
                return Err(invalid_public_key());
            }

            let size = (uncompressed.len() - 1) / 2;
            let mut output = Vec::with_capacity(1 + size);
            output.push(2 + (uncompressed[uncompressed.len() - 1] & 1));
            output.extend_from_slice(&uncompressed[1..1 + size]);

            Ok(output)
        }
        "hybrid" => {
            if uncompressed.is_empty() {
                return Err(invalid_public_key());
            }

            let mut output = uncompressed.to_vec();
            output[0] = 6 + (uncompressed[uncompressed.len() - 1] & 1);

            Ok(output)
        }
        other => Err(invalid_format(other)),
    }
}

impl EcdhState {
    fn new(curve: Curve) -> Self {
        Self {
            curve,
            private: None,
            public: None,
        }
    }

    fn generate_keys(&mut self) -> Result<()> {
        let curve = self.curve;

        let (private, public) = with_curve!(curve, |module| {
            let secret = module::SecretKey::try_generate_from_rng(&mut SysRng)
                .map_err(|_| operation_failed("Failed to generate ECDH keys"))?;
            let public = secret.public_key().to_sec1_point(false).as_bytes().to_vec();

            (Zeroizing::new(secret.to_bytes().to_vec()), public) as (Zeroizing<Vec<u8>>, Vec<u8>)
        });

        self.private = Some(private);
        self.public = Some(public);

        Ok(())
    }

    fn public_key(&self, format: &str) -> Result<Vec<u8>> {
        let public = if let Some(public) = &self.public {
            public.clone()
        } else if let Some(private) = &self.private {
            let curve = self.curve;

            with_curve!(curve, |module| {
                let secret = module::SecretKey::from_slice(private)
                    .map_err(|_| operation_failed("Failed to get ECDH public key"))?;

                Ok::<Vec<u8>, Error>(secret.public_key().to_sec1_point(false).as_bytes().to_vec())
            })?
        } else {
            return Err(operation_failed("Failed to get ECDH public key"));
        };

        encode_public(&public, format)
    }

    fn private_key(&self) -> Result<Vec<u8>> {
        self.private
            .as_ref()
            .map(|private| private.to_vec())
            .ok_or_else(|| operation_failed("Failed to get ECDH private key"))
    }

    fn set_private_key(&mut self, data: &[u8]) -> Result<()> {
        let curve = self.curve;
        let field_size = curve.field_size();
        let trimmed = data
            .iter()
            .position(|&byte| byte != 0)
            .map_or(&[][..], |index| &data[index..]);

        if trimmed.is_empty() || trimmed.len() > field_size {
            return Err(invalid_private_key());
        }

        let mut normalized = Zeroizing::new(vec![0u8; field_size]);
        normalized[field_size - trimmed.len()..].copy_from_slice(trimmed);

        let private = with_curve!(curve, |module| {
            let secret =
                module::SecretKey::from_slice(&normalized).map_err(|_| invalid_private_key())?;

            Ok::<Zeroizing<Vec<u8>>, Error>(Zeroizing::new(secret.to_bytes().to_vec()))
        })?;

        self.private = Some(private);
        self.public = None;

        Ok(())
    }

    fn set_public_key(&mut self, data: &[u8]) -> Result<()> {
        let public = parse_public(self.curve, data)?;
        self.public = Some(public);

        Ok(())
    }

    fn compute_secret(&self, other: &[u8]) -> Result<Vec<u8>> {
        let Some(private) = self.private.as_ref() else {
            return Err(operation_failed("Failed to compute ECDH key"));
        };
        let curve = self.curve;
        let other = parse_public(curve, other)?;

        with_curve!(curve, |module| {
            let secret = module::SecretKey::from_slice(private)
                .map_err(|_| operation_failed("Failed to compute ECDH key"))?;
            let public =
                module::PublicKey::from_sec1_bytes(&other).map_err(|_| invalid_public_key())?;
            let shared = module::elliptic_curve::ecdh::diffie_hellman(
                secret.to_nonzero_scalar(),
                public.as_affine(),
            );

            Ok::<Vec<u8>, Error>(shared.raw_secret_bytes().as_slice().to_vec())
        })
    }
}

#[op]
pub fn ecdh_create(ctx: Ctx<'_>, curve: String) -> Result<NativeObject<'_, EcdhState>> {
    let curve = Curve::parse(&curve).ok_or_else(invalid_curve)?;

    NativeObject::new(ctx, EcdhState::new(curve))
}

#[op]
pub fn ecdh_generate_keys(state: NativeObject<'_, EcdhState>) -> Result<()> {
    state.borrow_mut()?.generate_keys()
}

#[op]
pub fn ecdh_get_public_key<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, EcdhState>,
    format: String,
) -> Result<Uint8Array<'js>> {
    let public = state.borrow()?.public_key(&format)?;

    bytes(ctx, public)
}

#[op]
pub fn ecdh_get_private_key<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, EcdhState>,
) -> Result<Uint8Array<'js>> {
    let private = state.borrow()?.private_key()?;

    bytes(ctx, private)
}

#[op]
pub fn ecdh_set_private_key(state: NativeObject<'_, EcdhState>, key: Uint8Array<'_>) -> Result<()> {
    let key = crate::ops::secret(&key)?;

    state.borrow_mut()?.set_private_key(&key)
}

#[op]
pub fn ecdh_set_public_key(state: NativeObject<'_, EcdhState>, key: Uint8Array<'_>) -> Result<()> {
    let key = copy(&key)?;

    state.borrow_mut()?.set_public_key(&key)
}

#[op]
pub fn ecdh_compute_secret<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, EcdhState>,
    key: Uint8Array<'js>,
) -> Result<Uint8Array<'js>> {
    let key = copy(&key)?;
    let secret = state.borrow()?.compute_secret(&key)?;

    bytes(ctx, secret)
}

#[op]
pub fn ecdh_convert_key<'js>(
    ctx: Ctx<'js>,
    key: Uint8Array<'js>,
    curve: String,
    format: String,
) -> Result<Uint8Array<'js>> {
    let curve = Curve::parse(&curve).ok_or_else(invalid_curve)?;
    let key = copy(&key)?;
    let public = parse_public(curve, &key).map_err(|_| {
        Error::message("Failed to convert Buffer to EC_POINT")
            .with_code("ERR_CRYPTO_OPERATION_FAILED")
    })?;
    let output = encode_public(&public, &format)?;

    bytes(ctx, output)
}
