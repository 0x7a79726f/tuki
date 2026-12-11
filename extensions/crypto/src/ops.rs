use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use tuki_core::bytes::{with_bytes, with_bytes_mut};
use tuki_core::rquickjs::{
    ArrayBuffer, Class, Ctx, Exception, FromJs, JsLifetime, Promise, Result, TypedArray, Value,
    class::Trace,
};
use tuki_core::{op, rquickjs};
use zeroize::Zeroizing;

use crate::digest::{self, Algorithm, Digest};
use crate::jobs::{self, BufferResult, INLINE_BYTES};
use crate::kdf::{self, ScryptError};
use crate::random;

fn algorithm(ctx: &Ctx<'_>, name: &str) -> Result<Algorithm> {
    Algorithm::parse(name).ok_or_else(|| Exception::throw_type(ctx, "Unsupported digest"))
}

fn copy(array: &TypedArray<'_, u8>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

fn secret(array: &TypedArray<'_, u8>) -> Result<Zeroizing<Vec<u8>>> {
    copy(array).map(Zeroizing::new)
}

fn bytes<'js>(ctx: &Ctx<'js>, bytes: Vec<u8>) -> Result<TypedArray<'js, u8>> {
    TypedArray::new(ctx.clone(), bytes)
}

fn random_error(ctx: &Ctx<'_>, error: random::Error) -> rquickjs::Error {
    Exception::throw_message(ctx, &format!("Random number generation failed: {error}"))
}

#[op]
pub fn random_fill(ctx: Ctx<'_>, view: TypedArray<'_, u8>) -> Result<()> {
    // SAFETY: The wrapper passes views of unshared buffers. Filling runs Rust only.
    unsafe { with_bytes_mut(&view, random::fill) }?.map_err(|error| random_error(&ctx, error))
}

#[op]
pub fn random_bytes(ctx: Ctx<'_>, size: u32) -> Result<TypedArray<'_, u8>> {
    let output =
        random::bytes(size as usize).map_err(|message| Exception::throw_range(&ctx, &message))?;

    bytes(&ctx, output)
}

#[op]
pub fn random_bytes_async(ctx: Ctx<'_>, size: u32) -> Result<Promise<'_>> {
    let size = size as usize;
    let work = move || random::bytes(size).map(tuki_core::bytes::Bytes);

    if size <= INLINE_BYTES {
        return jobs::ready(&ctx, work());
    }

    jobs::blocking(&ctx, work)
}

/// A uniform integer in `0..range`. The wrapper validates Node's limits.
#[op]
pub fn random_int(ctx: Ctx<'_>, range: f64) -> Result<f64> {
    let invalid = || Exception::throw_range(&ctx, "Invalid random integer range");

    if !(range >= 1.0 && range <= random::MAX_RANGE as f64) {
        return Err(invalid());
    }

    random::int_below(range as u64)
        .map_err(|error| random_error(&ctx, error))?
        .map(|value| value as f64)
        .ok_or_else(invalid)
}

#[op]
pub fn random_uuid(ctx: Ctx<'_>) -> Result<String> {
    random::uuid_v4().map_err(|error| random_error(&ctx, error))
}

/// The output length in bytes of a named digest, or 0 when it is unsupported.
#[op]
pub fn digest_length(name: String) -> usize {
    Algorithm::parse(&name).map_or(0, Algorithm::output_len)
}

#[derive(Trace, JsLifetime)]
#[rquickjs::class(crate = "rquickjs")]
#[qjs(crate = "rquickjs")]
pub struct DigestState {
    #[qjs(skip_trace)]
    digest: Option<Digest>,
}

fn digest_state<'js>(ctx: Ctx<'js>, digest: Digest) -> Result<Class<'js, DigestState>> {
    Class::instance(
        ctx,
        DigestState {
            digest: Some(digest),
        },
    )
}

#[op]
pub fn create_hash(ctx: Ctx<'_>, name: String) -> Result<Class<'_, DigestState>> {
    let algorithm = algorithm(&ctx, &name)?;

    digest_state(ctx, Digest::hash(algorithm))
}

#[op]
pub fn create_hmac<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: TypedArray<'js, u8>,
) -> Result<Class<'js, DigestState>> {
    let algorithm = algorithm(&ctx, &name)?;
    // SAFETY: The wrapper passes views of unshared memory. Keying runs Rust only.
    let digest = unsafe { with_bytes(&key, |key| Digest::hmac(algorithm, key)) }?;

    digest_state(ctx, digest)
}

fn finalized(ctx: &Ctx<'_>) -> rquickjs::Error {
    Exception::throw_message(ctx, "Digest already called")
}

/// Add a well-formed string as UTF-8, or the bytes of a `Uint8Array`.
#[op]
pub fn digest_update<'js>(
    ctx: Ctx<'js>,
    state: Class<'js, DigestState>,
    data: Value<'js>,
) -> Result<()> {
    let mut state = state.try_borrow_mut()?;
    let digest = state.digest.as_mut().ok_or_else(|| finalized(&ctx))?;

    if let Some(text) = data.as_string() {
        digest.update(text.clone().to_cstring()?.as_bytes());

        return Ok(());
    }

    let view = TypedArray::<u8>::from_js(&ctx, data)?;

    // SAFETY: The wrapper passes views of unshared memory. Hashing runs Rust only.
    unsafe { with_bytes(&view, |bytes| digest.update(bytes)) }
}

#[op]
pub fn digest_final<'js>(
    ctx: Ctx<'js>,
    state: Class<'js, DigestState>,
) -> Result<TypedArray<'js, u8>> {
    let digest = state.try_borrow_mut()?.digest.take();
    let digest = digest.ok_or_else(|| finalized(&ctx))?;

    bytes(&ctx, digest.finalize())
}

#[op]
pub fn digest_copy<'js>(
    ctx: Ctx<'js>,
    state: Class<'js, DigestState>,
) -> Result<Class<'js, DigestState>> {
    let digest = state.try_borrow()?.digest.clone();
    let digest = digest.ok_or_else(|| finalized(&ctx))?;

    digest_state(ctx, digest)
}

#[op]
pub fn timing_safe_equal<'js>(
    ctx: Ctx<'js>,
    left: TypedArray<'js, u8>,
    right: TypedArray<'js, u8>,
) -> Result<bool> {
    // SAFETY: The wrapper passes views of unshared memory, and comparison runs Rust only.
    let equal = unsafe {
        with_bytes(&left, |left| {
            with_bytes(&right, |right| {
                (left.len() == right.len()).then(|| digest::constant_time_eq(left, right))
            })
        })
    }??;

    equal
        .ok_or_else(|| Exception::throw_range(&ctx, "Input buffers must have the same byte length"))
}

#[op]
pub fn pbkdf2_sync<'js>(
    ctx: Ctx<'js>,
    name: String,
    password: TypedArray<'js, u8>,
    salt: TypedArray<'js, u8>,
    iterations: u32,
    keylen: u32,
) -> Result<TypedArray<'js, u8>> {
    let algorithm = algorithm(&ctx, &name)?;
    // SAFETY: The wrapper passes views of unshared memory. Derivation runs Rust only.
    let output = unsafe {
        with_bytes(&password, |password| {
            with_bytes(&salt, |salt| {
                kdf::pbkdf2(algorithm, password, salt, iterations, keylen as usize)
            })
        })
    }??
    .map_err(|message| Exception::throw_message(&ctx, &message))?;

    bytes(&ctx, output)
}

#[op]
pub fn pbkdf2_async<'js>(
    ctx: Ctx<'js>,
    name: String,
    password: TypedArray<'js, u8>,
    salt: TypedArray<'js, u8>,
    iterations: u32,
    keylen: u32,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&ctx, &name)?;
    let password = secret(&password)?;
    let salt = copy(&salt)?;

    jobs::blocking(&ctx, move || {
        kdf::pbkdf2(algorithm, &password, &salt, iterations, keylen as usize)
            .map(tuki_core::bytes::Bytes)
    })
}

/// Convert `[N, r, p, maxmem]` from validated JavaScript integers. Values outside the
/// native ranges become invalid parameters rather than being truncated.
fn scrypt_params(values: &[f64]) -> std::result::Result<kdf::ScryptParams, ScryptError> {
    let integer = |value: f64, max: u64| {
        (value.fract() == 0.0 && (0.0..=max as f64).contains(&value)).then_some(value as u64)
    };
    let [n, r, p, maxmem] = values else {
        return Err(ScryptError::InvalidParams);
    };
    let n = integer(*n, u64::from(u32::MAX)).ok_or(ScryptError::InvalidParams)?;
    let r = integer(*r, u64::from(u32::MAX)).ok_or(ScryptError::InvalidParams)?;
    let p = integer(*p, u64::from(u32::MAX)).ok_or(ScryptError::InvalidParams)?;
    let maxmem = integer(*maxmem, (1 << 53) - 1).ok_or(ScryptError::InvalidParams)?;

    kdf::scrypt_params(n, r as u32, p as u32, maxmem)
}

fn checked_scrypt_params(ctx: &Ctx<'_>, values: &[f64]) -> Result<kdf::ScryptParams> {
    scrypt_params(values).map_err(|_| Exception::throw_range(ctx, "Invalid scrypt params"))
}

/// Validate `[N, r, p, maxmem]`. Returns 0 when valid, 1 for invalid parameters, and 2
/// when a memory limit is exceeded.
#[op]
pub fn scrypt_check(values: Vec<f64>) -> u32 {
    match scrypt_params(&values) {
        Ok(_) => 0,
        Err(ScryptError::InvalidParams) => 1,
        Err(ScryptError::MemoryLimit) => 2,
    }
}

#[op]
pub fn scrypt_sync<'js>(
    ctx: Ctx<'js>,
    password: TypedArray<'js, u8>,
    salt: TypedArray<'js, u8>,
    params: Vec<f64>,
    keylen: u32,
) -> Result<TypedArray<'js, u8>> {
    let params = checked_scrypt_params(&ctx, &params)?;
    // SAFETY: The wrapper passes views of unshared memory. Derivation runs Rust only.
    let output = unsafe {
        with_bytes(&password, |password| {
            with_bytes(&salt, |salt| {
                kdf::scrypt(password, salt, params, keylen as usize)
            })
        })
    }??
    .map_err(|message| Exception::throw_message(&ctx, &message))?;

    bytes(&ctx, output)
}

#[op]
pub fn scrypt_async<'js>(
    ctx: Ctx<'js>,
    password: TypedArray<'js, u8>,
    salt: TypedArray<'js, u8>,
    params: Vec<f64>,
    keylen: u32,
) -> Result<Promise<'js>> {
    let params = checked_scrypt_params(&ctx, &params)?;
    let password = secret(&password)?;
    let salt = copy(&salt)?;

    jobs::blocking(&ctx, move || {
        kdf::scrypt(&password, &salt, params, keylen as usize).map(tuki_core::bytes::Bytes)
    })
}

/// Web Crypto `digest()`. Resolves to an `ArrayBuffer`.
#[op]
pub fn digest_async<'js>(
    ctx: Ctx<'js>,
    name: String,
    data: TypedArray<'js, u8>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&ctx, &name)?;

    if data.len() <= INLINE_BYTES {
        // SAFETY: The wrapper passes a private copy. Hashing runs Rust only.
        let output = unsafe { with_bytes(&data, |data| algorithm.digest(data)) }?;

        return jobs::ready(&ctx, Ok(BufferResult(output)));
    }

    let data = copy(&data)?;

    jobs::blocking(&ctx, move || Ok(BufferResult(algorithm.digest(&data))))
}

/// Secret key bytes behind a `CryptoKey`. JavaScript holds this handle only in a
/// private field, and the bytes are cleared when the last reference is dropped.
#[derive(Trace, JsLifetime)]
#[rquickjs::class(crate = "rquickjs")]
#[qjs(crate = "rquickjs")]
pub struct KeyMaterial {
    #[qjs(skip_trace)]
    bytes: Arc<Zeroizing<Vec<u8>>>,
}

fn key_material(ctx: Ctx<'_>, bytes: Zeroizing<Vec<u8>>) -> Result<Class<'_, KeyMaterial>> {
    Class::instance(
        ctx,
        KeyMaterial {
            bytes: Arc::new(bytes),
        },
    )
}

#[op]
pub fn key_from_bytes<'js>(
    ctx: Ctx<'js>,
    data: TypedArray<'js, u8>,
) -> Result<Class<'js, KeyMaterial>> {
    let bytes = secret(&data)?;

    key_material(ctx, bytes)
}

/// Decode a JWK `k` member, which RFC 7518 defines as unpadded base64url.
#[op]
pub fn key_from_jwk(ctx: Ctx<'_>, encoded: String) -> Result<Option<Class<'_, KeyMaterial>>> {
    let mut bytes = Zeroizing::new(Vec::new());

    if URL_SAFE_NO_PAD
        .decode_vec(encoded.as_bytes(), &mut bytes)
        .is_err()
    {
        return Ok(None);
    }

    key_material(ctx, bytes).map(Some)
}

#[op]
pub fn key_generate(ctx: Ctx<'_>, byte_length: u32) -> Result<Class<'_, KeyMaterial>> {
    let bytes = random::bytes(byte_length as usize)
        .map(Zeroizing::new)
        .map_err(|message| Exception::throw_message(&ctx, &message))?;

    key_material(ctx, bytes)
}

#[op]
pub fn key_byte_length(key: Class<'_, KeyMaterial>) -> Result<usize> {
    Ok(key.try_borrow()?.bytes.len())
}

#[op]
pub fn key_export_raw<'js>(
    ctx: Ctx<'js>,
    key: Class<'js, KeyMaterial>,
) -> Result<ArrayBuffer<'js>> {
    ArrayBuffer::new_copy(ctx, key.try_borrow()?.bytes.as_slice())
}

#[op]
pub fn key_export_jwk(key: Class<'_, KeyMaterial>) -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(key.try_borrow()?.bytes.as_slice()))
}

fn key_bytes(key: &Class<'_, KeyMaterial>) -> Result<Arc<Zeroizing<Vec<u8>>>> {
    Ok(key.try_borrow()?.bytes.clone())
}

#[op]
pub fn hmac_sign<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: Class<'js, KeyMaterial>,
    data: TypedArray<'js, u8>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&ctx, &name)?;
    let key = key_bytes(&key)?;

    if data.len() <= INLINE_BYTES {
        // SAFETY: The wrapper passes a private copy. Signing runs Rust only.
        let output = unsafe { with_bytes(&data, |data| digest::hmac(algorithm, &key, data)) }?;

        return jobs::ready(&ctx, Ok(BufferResult(output)));
    }

    let data = copy(&data)?;

    jobs::blocking(&ctx, move || {
        Ok(BufferResult(digest::hmac(algorithm, &key, &data)))
    })
}

#[op]
pub fn hmac_verify<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: Class<'js, KeyMaterial>,
    signature: TypedArray<'js, u8>,
    data: TypedArray<'js, u8>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&ctx, &name)?;
    let key = key_bytes(&key)?;

    if data.len() <= INLINE_BYTES {
        // SAFETY: The wrapper passes private copies. Verification runs Rust only.
        let valid = unsafe {
            with_bytes(&signature, |signature| {
                with_bytes(&data, |data| {
                    digest::hmac_verify(algorithm, &key, data, signature)
                })
            })
        }??;

        return jobs::ready(&ctx, Ok(valid));
    }

    let signature = copy(&signature)?;
    let data = copy(&data)?;

    jobs::blocking(&ctx, move || {
        Ok(digest::hmac_verify(algorithm, &key, &data, &signature))
    })
}
