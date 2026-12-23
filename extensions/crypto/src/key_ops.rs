//! Operations on RSA, EC and Ed25519 keys for `node:crypto`.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use tuki_core::op;
use tuki_core::values::{
    self, Ctx, Error, IntoJs, NativeObject, Promise, Result, Uint8Array, Value,
};

use crate::asymmetric::{
    self, Curve, Encoding, EncryptionPadding, Jwk, Key, RawEncryptionPadding, SaltLength,
    SignaturePadding,
};
use crate::digest::Algorithm;
use crate::jobs;

/// A key held by a JavaScript `KeyObject`.
pub struct KeyHandle(Key);

type Handle<'js> = NativeObject<'js, KeyHandle>;

fn key_error(error: asymmetric::Error) -> values::Error {
    // Node raises argument and key type problems as TypeError, and library failures as Error.
    let code = error.code;
    let error = if code.starts_with("ERR_CRYPTO_INVALID") {
        Error::type_error(error.message)
    } else {
        Error::message(error.message)
    };

    error.with_code(code)
}

fn handle(ctx: Ctx<'_>, key: Key) -> Result<Handle<'_>> {
    NativeObject::new(ctx, KeyHandle(key))
}

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { tuki_core::bytes::with_bytes(array, <[u8]>::to_vec) }
}

fn encoding(name: &str) -> Result<Encoding> {
    Encoding::parse(name).ok_or_else(|| Error::type_error(format!("Unknown key encoding {name}")))
}

/// An empty name selects the key type's default digest.
fn digest(name: &str) -> Result<Option<Algorithm>> {
    if name.is_empty() {
        return Ok(None);
    }

    Algorithm::parse(name)
        .map(Some)
        .ok_or_else(|| Error::type_error(format!("Invalid digest: {name}")))
}

fn salt_length(value: i32) -> SaltLength {
    match value {
        -1 => SaltLength::Digest,
        // RSA_PSS_SALTLEN_MAX_SIGN and RSA_PSS_SALTLEN_AUTO share the value -2.
        -2 => SaltLength::Max,
        length => SaltLength::Exact(usize::try_from(length).unwrap_or(0)),
    }
}

fn signature_padding(pss: bool) -> SignaturePadding {
    if pss {
        SignaturePadding::Pss
    } else {
        SignaturePadding::Pkcs1
    }
}

fn encryption_padding(oaep: bool) -> EncryptionPadding {
    if oaep {
        EncryptionPadding::Oaep
    } else {
        EncryptionPadding::Pkcs1
    }
}

#[op]
pub fn asymmetric_key_from_pem(ctx: Ctx<'_>, text: String) -> Result<Handle<'_>> {
    let key = Key::from_pem(&text).map_err(key_error)?;

    handle(ctx, key)
}

#[op]
pub fn asymmetric_key_from_der<'js>(
    ctx: Ctx<'js>,
    data: Uint8Array<'js>,
    encoding_name: String,
    private: bool,
) -> Result<Handle<'js>> {
    let der = zeroize::Zeroizing::new(copy(&data)?);
    let key = Key::from_der(&der, encoding(&encoding_name)?, private).map_err(key_error)?;

    handle(ctx, key)
}

/// `members` holds `kty`, `crv`, `n`, `e`, `d`, `p`, `q`, `x` and `y`, with empty strings
/// for absent members.
#[op]
pub fn asymmetric_key_from_jwk(ctx: Ctx<'_>, members: Vec<String>) -> Result<Handle<'_>> {
    let invalid = || Error::type_error("Invalid JWK").with_code("ERR_CRYPTO_INVALID_JWK");
    let [kty, crv, n, e, d, p, q, x, y] =
        <[String; 9]>::try_from(members).map_err(|_| invalid())?;
    let decode = |value: String| -> Result<Option<Vec<u8>>> {
        if value.is_empty() {
            return Ok(None);
        }

        URL_SAFE_NO_PAD
            .decode(value.trim_end_matches('='))
            .map(Some)
            .map_err(|_| invalid())
    };
    let jwk = Jwk {
        kty,
        crv,
        n: decode(n)?,
        e: decode(e)?,
        d: decode(d)?,
        p: decode(p)?,
        q: decode(q)?,
        x: decode(x)?,
        y: decode(y)?,
    };
    let key = Key::from_jwk(&jwk).map_err(key_error)?;

    handle(ctx, key)
}

#[op]
pub fn asymmetric_key_public<'js>(ctx: Ctx<'js>, key: Handle<'js>) -> Result<Handle<'js>> {
    let public = key.borrow()?.0.public();

    handle(ctx, public)
}

#[op]
pub fn asymmetric_key_is_private(key: Handle<'_>) -> Result<bool> {
    Ok(key.borrow()?.0.is_private())
}

#[op]
pub fn asymmetric_key_type(key: Handle<'_>) -> Result<String> {
    Ok(key.borrow()?.0.kind().to_owned())
}

/// The OpenSSL curve name of an EC key, or an empty string for other keys.
#[op]
pub fn asymmetric_key_curve(key: Handle<'_>) -> Result<String> {
    Ok(key
        .borrow()?
        .0
        .curve()
        .map_or("", Curve::openssl_name)
        .to_owned())
}

/// The modulus length in bits of an RSA key, or 0 for other keys.
#[op]
pub fn asymmetric_key_modulus_length(key: Handle<'_>) -> Result<u32> {
    Ok(key.borrow()?.0.rsa_details().map_or(0, |(bits, _)| bits))
}

/// The big-endian public exponent of an RSA key, or an empty array for other keys.
#[op]
pub fn asymmetric_key_public_exponent<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
) -> Result<Uint8Array<'js>> {
    let exponent = key
        .borrow()?
        .0
        .rsa_details()
        .map(|(_, exponent)| exponent)
        .unwrap_or_default();

    Uint8Array::new(ctx, &exponent)
}

#[op]
pub fn asymmetric_key_export_der<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    encoding_name: String,
) -> Result<Uint8Array<'js>> {
    let der = key
        .borrow()?
        .0
        .to_der(encoding(&encoding_name)?)
        .map_err(key_error)?;
    let der = zeroize::Zeroizing::new(der);

    Uint8Array::new(ctx, &der)
}

#[op]
pub fn asymmetric_key_export_pem(key: Handle<'_>, encoding_name: String) -> Result<String> {
    key.borrow()?
        .0
        .to_pem(encoding(&encoding_name)?)
        .map_err(key_error)
}

/// JWK members as alternating names and values, in the order Node exports them.
#[op]
pub fn asymmetric_key_export_jwk(key: Handle<'_>) -> Result<Vec<String>> {
    let members = key.borrow()?.0.to_jwk().map_err(key_error)?;
    let mut flat = Vec::with_capacity(members.len() * 2);

    for (name, value) in members {
        flat.push(name.to_owned());
        flat.push(value);
    }

    Ok(flat)
}

#[op]
pub fn asymmetric_key_equals<'js>(left: Handle<'js>, right: Handle<'js>) -> Result<bool> {
    let left = left.borrow()?;
    let right = right.borrow()?;

    Ok(left.0.same_as(&right.0))
}

#[op]
pub fn asymmetric_sign<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    digest_name: String,
    data: Uint8Array<'js>,
    pss: bool,
    salt: i32,
    p1363: bool,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let signature = key
        .borrow()?
        .0
        .sign(
            digest(&digest_name)?,
            &data,
            signature_padding(pss),
            salt_length(salt),
            p1363,
        )
        .map_err(key_error)?;

    Uint8Array::new(ctx, &signature)
}

#[op]
#[allow(clippy::too_many_arguments, reason = "mirrors crypto.verify() options")]
pub fn asymmetric_verify<'js>(
    key: Handle<'js>,
    digest_name: String,
    data: Uint8Array<'js>,
    signature: Uint8Array<'js>,
    pss: bool,
    salt: i32,
    p1363: bool,
) -> Result<bool> {
    let data = copy(&data)?;
    let signature = copy(&signature)?;

    key.borrow()?
        .0
        .verify(
            digest(&digest_name)?,
            &data,
            &signature,
            signature_padding(pss),
            salt_length(salt),
            p1363,
        )
        .map_err(key_error)
}

#[op]
pub fn asymmetric_encrypt<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    data: Uint8Array<'js>,
    oaep: bool,
    oaep_digest: String,
    label: Uint8Array<'js>,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let label = copy(&label)?;
    let oaep_digest = digest(&oaep_digest)?.unwrap_or(Algorithm::Sha1);
    let output = key
        .borrow()?
        .0
        .encrypt(&data, encryption_padding(oaep), oaep_digest, &label)
        .map_err(key_error)?;

    Uint8Array::new(ctx, &output)
}

#[op]
pub fn asymmetric_decrypt<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    data: Uint8Array<'js>,
    oaep: bool,
    oaep_digest: String,
    label: Uint8Array<'js>,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let label = copy(&label)?;
    let oaep_digest = digest(&oaep_digest)?.unwrap_or(Algorithm::Sha1);
    let output = key
        .borrow()?
        .0
        .decrypt(&data, encryption_padding(oaep), oaep_digest, &label)
        .map_err(key_error)?;
    let output = zeroize::Zeroizing::new(output);

    Uint8Array::new(ctx, &output)
}

#[op]
pub fn asymmetric_private_encrypt<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    data: Uint8Array<'js>,
    pkcs1: bool,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let padding = if pkcs1 {
        RawEncryptionPadding::Pkcs1
    } else {
        RawEncryptionPadding::None
    };
    let output = key
        .borrow()?
        .0
        .private_encrypt(&data, padding)
        .map_err(key_error)?;

    Uint8Array::new(ctx, &output)
}

#[op]
pub fn asymmetric_public_decrypt<'js>(
    ctx: Ctx<'js>,
    key: Handle<'js>,
    data: Uint8Array<'js>,
    pkcs1: bool,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let padding = if pkcs1 {
        RawEncryptionPadding::Pkcs1
    } else {
        RawEncryptionPadding::None
    };
    let output = key
        .borrow()?
        .0
        .public_decrypt(&data, padding)
        .map_err(key_error)?;

    Uint8Array::new(ctx, &output)
}

#[op]
pub fn asymmetric_diffie_hellman<'js>(
    ctx: Ctx<'js>,
    private: Handle<'js>,
    public: Handle<'js>,
) -> Result<Uint8Array<'js>> {
    let private = private.borrow()?;
    let public = public.borrow()?;

    if !private.0.is_private() {
        return Err(
            Error::type_error("Invalid key object type public, expected private.")
                .with_code("ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE"),
        );
    }

    let output = private.0.diffie_hellman(&public.0).map_err(key_error)?;

    Uint8Array::new(ctx, &output)
}

/// Describes a key pair to generate. `kind` is `rsa`, `ec`, `ed25519` or `x25519`.
fn generate(kind: &str, bits: u32, exponent: &[u8], curve: &str) -> asymmetric::Result<Key> {
    match kind {
        "rsa" => Key::generate_rsa(bits as usize, exponent),
        "ec" => {
            let curve = Curve::parse(curve).ok_or_else(|| asymmetric::Error {
                code: "ERR_CRYPTO_INVALID_CURVE",
                message: "Invalid EC curve name".to_owned(),
            })?;

            Key::generate_ec(curve)
        }
        "ed25519" => Key::generate_ed25519(),
        "x25519" => Key::generate_x25519(),
        _ => Err(asymmetric::Error {
            code: "ERR_INVALID_ARG_VALUE",
            message: format!("Unsupported key type {kind}"),
        }),
    }
}

/// Generate a private key. The public key comes from `asymmetricKeyPublic()`.
#[op]
pub fn asymmetric_generate<'js>(
    ctx: Ctx<'js>,
    kind: String,
    bits: u32,
    exponent: Uint8Array<'js>,
    curve: String,
) -> Result<Handle<'js>> {
    let exponent = copy(&exponent)?;
    let key = generate(&kind, bits, &exponent, &curve).map_err(key_error)?;

    handle(ctx, key)
}

struct GeneratedKey(Key);

impl<'js> IntoJs<'js> for GeneratedKey {
    fn into_js(self, ctx: Ctx<'js>) -> values::Result<Value<'js>> {
        Ok(handle(ctx, self.0)?.as_value())
    }
}

/// Generate a private key on the blocking pool, since RSA generation can take seconds.
#[op]
pub fn asymmetric_generate_async<'js>(
    ctx: Ctx<'js>,
    kind: String,
    bits: u32,
    exponent: Uint8Array<'js>,
    curve: String,
) -> Result<Promise<'js>> {
    let exponent = copy(&exponent)?;

    jobs::blocking(ctx, move || {
        generate(&kind, bits, &exponent, &curve)
            .map(GeneratedKey)
            .map_err(|error| error.message)
    })
}
