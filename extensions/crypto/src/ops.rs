use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use num_bigint::BigUint;
use tuki_core::bytes::{with_bytes, with_bytes_mut};
use tuki_core::op;
use tuki_core::values::{
    self, ArrayBuffer, Ctx, Error, FromJs, NativeObject, Promise, Result, Uint8Array, Value,
};
use zeroize::Zeroizing;

use crate::digest::{self, Algorithm, Digest};
use crate::gcm;
use crate::jobs::{self, BufferResult, INLINE_BYTES};
use crate::kdf::{self, ScryptError};
use crate::prime;
use crate::random;

fn algorithm(name: &str) -> Result<Algorithm> {
    Algorithm::parse(name).ok_or_else(|| Error::type_error("Unsupported digest"))
}

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

pub(crate) fn secret(array: &Uint8Array<'_>) -> Result<Zeroizing<Vec<u8>>> {
    copy(array).map(Zeroizing::new)
}

fn bytes<'js>(ctx: Ctx<'js>, bytes: Vec<u8>) -> Result<Uint8Array<'js>> {
    Uint8Array::new(ctx, &bytes)
}

fn random_error(error: random::Error) -> values::Error {
    Error::message(format!("Random number generation failed: {error}"))
}

#[op]
pub fn random_fill(view: Uint8Array<'_>) -> Result<()> {
    // SAFETY: The wrapper passes views of unshared buffers. Filling runs Rust only.
    unsafe { with_bytes_mut(&view, random::fill) }?.map_err(random_error)
}

#[op]
pub fn random_bytes(ctx: Ctx<'_>, size: u32) -> Result<Uint8Array<'_>> {
    let output = random::bytes(size as usize).map_err(Error::range_error)?;

    bytes(ctx, output)
}

#[op]
pub fn random_bytes_async(ctx: Ctx<'_>, size: u32) -> Result<Promise<'_>> {
    let size = size as usize;
    let work = move || random::bytes(size).map(tuki_core::bytes::Bytes);

    if size <= INLINE_BYTES {
        return jobs::ready(ctx, work());
    }

    jobs::blocking(ctx, work)
}

/// A uniform integer in `0..range`. The wrapper validates Node's limits.
#[op]
pub fn random_int(range: f64) -> Result<f64> {
    let invalid = || Error::range_error("Invalid random integer range");

    if !(range >= 1.0 && range <= random::MAX_RANGE as f64) {
        return Err(invalid());
    }

    random::int_below(range as u64)
        .map_err(random_error)?
        .map(|value| value as f64)
        .ok_or_else(invalid)
}

#[op]
pub fn random_uuid() -> Result<String> {
    random::uuid_v4().map_err(random_error)
}

/// The output length in bytes of a named digest, or 0 when it is unsupported.
#[op]
pub fn digest_length(name: String) -> usize {
    Algorithm::parse(&name).map_or(0, Algorithm::output_len)
}

pub struct DigestState {
    digest: Option<Digest>,
}

fn digest_state<'js>(ctx: Ctx<'js>, digest: Digest) -> Result<NativeObject<'js, DigestState>> {
    NativeObject::new(
        ctx,
        DigestState {
            digest: Some(digest),
        },
    )
}

#[op]
pub fn create_hash(ctx: Ctx<'_>, name: String) -> Result<NativeObject<'_, DigestState>> {
    let algorithm = algorithm(&name)?;

    digest_state(ctx, Digest::hash(algorithm))
}

#[op]
pub fn create_hmac<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: Uint8Array<'js>,
) -> Result<NativeObject<'js, DigestState>> {
    let algorithm = algorithm(&name)?;
    // SAFETY: The wrapper passes views of unshared memory. Keying runs Rust only.
    let digest = unsafe { with_bytes(&key, |key| Digest::hmac(algorithm, key)) }?;

    digest_state(ctx, digest)
}

fn finalized() -> values::Error {
    Error::message("Digest already called")
}

/// Add a well-formed string as UTF-8, or the bytes of a `Uint8Array`.
#[op]
pub fn digest_update<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, DigestState>,
    data: Value<'js>,
) -> Result<()> {
    let mut state = state.borrow_mut()?;
    let digest = state.digest.as_mut().ok_or_else(finalized)?;

    if let Some(text) = data.as_string() {
        digest.update(text.as_bytes());

        return Ok(());
    }

    let view = Uint8Array::from_js(ctx, data)?;

    // SAFETY: The wrapper passes views of unshared memory. Hashing runs Rust only.
    unsafe { with_bytes(&view, |bytes| digest.update(bytes)) }
}

#[op]
pub fn digest_final<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, DigestState>,
) -> Result<Uint8Array<'js>> {
    let digest = state.borrow_mut()?.digest.take();
    let digest = digest.ok_or_else(finalized)?;

    bytes(ctx, digest.finalize())
}

#[op]
pub fn digest_copy<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, DigestState>,
) -> Result<NativeObject<'js, DigestState>> {
    let digest = state.borrow()?.digest.clone();
    let digest = digest.ok_or_else(finalized)?;

    digest_state(ctx, digest)
}

#[op]
pub fn timing_safe_equal<'js>(left: Uint8Array<'js>, right: Uint8Array<'js>) -> Result<bool> {
    // SAFETY: The wrapper passes views of unshared memory, and comparison runs Rust only.
    let equal = unsafe {
        with_bytes(&left, |left| {
            with_bytes(&right, |right| {
                (left.len() == right.len()).then(|| digest::constant_time_eq(left, right))
            })
        })
    }??;

    equal.ok_or_else(|| Error::range_error("Input buffers must have the same byte length"))
}

#[op]
pub fn pbkdf2_sync<'js>(
    ctx: Ctx<'js>,
    name: String,
    password: Uint8Array<'js>,
    salt: Uint8Array<'js>,
    iterations: u32,
    keylen: u32,
) -> Result<Uint8Array<'js>> {
    let algorithm = algorithm(&name)?;
    // SAFETY: The wrapper passes views of unshared memory. Derivation runs Rust only.
    let output = unsafe {
        with_bytes(&password, |password| {
            with_bytes(&salt, |salt| {
                kdf::pbkdf2(algorithm, password, salt, iterations, keylen as usize)
            })
        })
    }??
    .map_err(Error::message)?;

    bytes(ctx, output)
}

#[op]
pub fn pbkdf2_async<'js>(
    ctx: Ctx<'js>,
    name: String,
    password: Uint8Array<'js>,
    salt: Uint8Array<'js>,
    iterations: u32,
    keylen: u32,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;
    let password = secret(&password)?;
    let salt = copy(&salt)?;

    jobs::blocking(ctx, move || {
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

fn checked_scrypt_params(values: &[f64]) -> Result<kdf::ScryptParams> {
    scrypt_params(values).map_err(|_| Error::range_error("Invalid scrypt params"))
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
    password: Uint8Array<'js>,
    salt: Uint8Array<'js>,
    params: Vec<f64>,
    keylen: u32,
) -> Result<Uint8Array<'js>> {
    let params = checked_scrypt_params(&params)?;
    // SAFETY: The wrapper passes views of unshared memory. Derivation runs Rust only.
    let output = unsafe {
        with_bytes(&password, |password| {
            with_bytes(&salt, |salt| {
                kdf::scrypt(password, salt, params, keylen as usize)
            })
        })
    }??
    .map_err(Error::message)?;

    bytes(ctx, output)
}

#[op]
pub fn scrypt_async<'js>(
    ctx: Ctx<'js>,
    password: Uint8Array<'js>,
    salt: Uint8Array<'js>,
    params: Vec<f64>,
    keylen: u32,
) -> Result<Promise<'js>> {
    let params = checked_scrypt_params(&params)?;
    let password = secret(&password)?;
    let salt = copy(&salt)?;

    jobs::blocking(ctx, move || {
        kdf::scrypt(&password, &salt, params, keylen as usize).map(tuki_core::bytes::Bytes)
    })
}

/// Web Crypto `digest()`. Resolves to an `ArrayBuffer`.
#[op]
pub fn digest_async<'js>(
    ctx: Ctx<'js>,
    name: String,
    data: Uint8Array<'js>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;

    if data.byte_length()? <= INLINE_BYTES {
        // SAFETY: The wrapper passes a private copy. Hashing runs Rust only.
        let output = unsafe { with_bytes(&data, |data| algorithm.digest(data)) }?;

        return jobs::ready(ctx, Ok(BufferResult(output)));
    }

    let data = copy(&data)?;

    jobs::blocking(ctx, move || Ok(BufferResult(algorithm.digest(&data))))
}

/// Secret key bytes behind a `CryptoKey`. JavaScript holds this handle only in a
/// private field, and the bytes are cleared when the last reference is dropped.
pub struct KeyMaterial {
    pub(crate) bytes: Arc<Zeroizing<Vec<u8>>>,
}

fn key_material(ctx: Ctx<'_>, bytes: Zeroizing<Vec<u8>>) -> Result<NativeObject<'_, KeyMaterial>> {
    NativeObject::new(
        ctx,
        KeyMaterial {
            bytes: Arc::new(bytes),
        },
    )
}

#[op]
pub fn key_from_bytes<'js>(
    ctx: Ctx<'js>,
    data: Uint8Array<'js>,
) -> Result<NativeObject<'js, KeyMaterial>> {
    let bytes = secret(&data)?;

    key_material(ctx, bytes)
}

/// Decode a JWK `k` member, which RFC 7518 defines as unpadded base64url.
#[op]
pub fn key_from_jwk(
    ctx: Ctx<'_>,
    encoded: String,
) -> Result<Option<NativeObject<'_, KeyMaterial>>> {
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
pub fn key_generate(ctx: Ctx<'_>, byte_length: u32) -> Result<NativeObject<'_, KeyMaterial>> {
    let bytes = random::bytes(byte_length as usize)
        .map(Zeroizing::new)
        .map_err(Error::message)?;

    key_material(ctx, bytes)
}

#[op]
pub fn key_byte_length(key: NativeObject<'_, KeyMaterial>) -> Result<usize> {
    Ok(key.borrow()?.bytes.len())
}

#[op]
pub fn key_export_raw<'js>(
    ctx: Ctx<'js>,
    key: NativeObject<'js, KeyMaterial>,
) -> Result<ArrayBuffer<'js>> {
    ArrayBuffer::new(ctx, key.borrow()?.bytes.as_slice())
}

#[op]
pub fn key_export_jwk(key: NativeObject<'_, KeyMaterial>) -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(key.borrow()?.bytes.as_slice()))
}

fn key_bytes(key: &NativeObject<'_, KeyMaterial>) -> Result<Arc<Zeroizing<Vec<u8>>>> {
    Ok(key.borrow()?.bytes.clone())
}

#[op]
pub fn hmac_sign<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: NativeObject<'js, KeyMaterial>,
    data: Uint8Array<'js>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;
    let key = key_bytes(&key)?;

    if data.byte_length()? <= INLINE_BYTES {
        // SAFETY: The wrapper passes a private copy. Signing runs Rust only.
        let output = unsafe { with_bytes(&data, |data| digest::hmac(algorithm, &key, data)) }?;

        return jobs::ready(ctx, Ok(BufferResult(output)));
    }

    let data = copy(&data)?;

    jobs::blocking(ctx, move || {
        Ok(BufferResult(digest::hmac(algorithm, &key, &data)))
    })
}

#[op]
pub fn hmac_verify<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: NativeObject<'js, KeyMaterial>,
    signature: Uint8Array<'js>,
    data: Uint8Array<'js>,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;
    let key = key_bytes(&key)?;

    if data.byte_length()? <= INLINE_BYTES {
        // SAFETY: The wrapper passes private copies. Verification runs Rust only.
        let valid = unsafe {
            with_bytes(&signature, |signature| {
                with_bytes(&data, |data| {
                    digest::hmac_verify(algorithm, &key, data, signature)
                })
            })
        }??;

        return jobs::ready(ctx, Ok(valid));
    }

    let signature = copy(&signature)?;
    let data = copy(&data)?;

    jobs::blocking(ctx, move || {
        Ok(digest::hmac_verify(algorithm, &key, &data, &signature))
    })
}

#[op]
pub fn key_derive_pbkdf2<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: NativeObject<'js, KeyMaterial>,
    salt: Uint8Array<'js>,
    iterations: u32,
    length: u32,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;
    let key = key_bytes(&key)?;
    let salt = copy(&salt)?;
    jobs::blocking(ctx, move || {
        if iterations == 0 {
            return Err("PBKDF2 iterations must be positive".to_owned());
        }
        if length == 0 {
            return Ok(BufferResult(Vec::new()));
        }
        kdf::pbkdf2(algorithm, &key, &salt, iterations, length as usize).map(BufferResult)
    })
}

#[op]
pub fn key_derive_hkdf<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: NativeObject<'js, KeyMaterial>,
    salt: Uint8Array<'js>,
    info: Uint8Array<'js>,
    length: u32,
) -> Result<Promise<'js>> {
    let algorithm = algorithm(&name)?;
    let key = key_bytes(&key)?;
    let salt = copy(&salt)?;
    let info = copy(&info)?;
    jobs::blocking(ctx, move || {
        kdf::hkdf(algorithm, &key, &salt, &info, length as usize).map(BufferResult)
    })
}

#[op]
pub fn key_derive_hkdf_sync<'js>(
    ctx: Ctx<'js>,
    name: String,
    key: NativeObject<'js, KeyMaterial>,
    salt: Uint8Array<'js>,
    info: Uint8Array<'js>,
    length: u32,
) -> Result<ArrayBuffer<'js>> {
    let algorithm = algorithm(&name)?;
    let key = key_bytes(&key)?;
    let salt = copy(&salt)?;
    let info = copy(&info)?;
    let output =
        kdf::hkdf(algorithm, &key, &salt, &info, length as usize).map_err(Error::message)?;

    ArrayBuffer::new(ctx, &output)
}

/// AES-GCM encryption for Web Crypto. Failures reject and become an OperationError.
#[op]
pub fn aes_gcm_encrypt<'js>(
    ctx: Ctx<'js>,
    key: NativeObject<'js, KeyMaterial>,
    iv: Uint8Array<'js>,
    additional_data: Uint8Array<'js>,
    data: Uint8Array<'js>,
    tag_bytes: u32,
) -> Result<Promise<'js>> {
    let key = key_bytes(&key)?;
    let iv = copy(&iv)?;
    let additional_data = copy(&additional_data)?;
    let data = copy(&data)?;
    let tag_bytes = tag_bytes as usize;

    jobs::blocking(ctx, move || {
        gcm::encrypt(&key, &iv, &additional_data, &data, tag_bytes).map(BufferResult)
    })
}

/// AES-GCM decryption for Web Crypto. A tag mismatch rejects and becomes an OperationError.
#[op]
pub fn aes_gcm_decrypt<'js>(
    ctx: Ctx<'js>,
    key: NativeObject<'js, KeyMaterial>,
    iv: Uint8Array<'js>,
    additional_data: Uint8Array<'js>,
    data: Uint8Array<'js>,
    tag_bytes: u32,
) -> Result<Promise<'js>> {
    let key = key_bytes(&key)?;
    let iv = copy(&iv)?;
    let additional_data = copy(&additional_data)?;
    let data = copy(&data)?;
    let tag_bytes = tag_bytes as usize;

    jobs::blocking(ctx, move || {
        gcm::decrypt(&key, &iv, &additional_data, &data, tag_bytes).map(BufferResult)
    })
}

struct PrimeRequest {
    bits: u32,
    safe: bool,
    add: Option<BigUint>,
    rem: Option<BigUint>,
}

impl PrimeRequest {
    fn new(
        bits: u32,
        safe: bool,
        add: Option<Uint8Array<'_>>,
        rem: Option<Uint8Array<'_>>,
    ) -> Result<Self> {
        let integer = |array: Option<Uint8Array<'_>>| {
            array
                .map(|array| copy(&array).map(|bytes| BigUint::from_bytes_be(&bytes)))
                .transpose()
        };

        Ok(Self {
            bits,
            safe,
            add: integer(add)?,
            rem: integer(rem)?,
        })
    }

    fn generate(&self) -> std::result::Result<BufferResult, String> {
        prime::generate(self.bits, self.safe, self.add.as_ref(), self.rem.as_ref())
            .map(|prime| BufferResult(prime.to_bytes_be()))
    }
}

/// `crypto.generatePrimeSync()`. The wrapper has validated `add` against `bits` and
/// `rem` against `add`, so generation errors are the ones OpenSSL would report.
#[op]
pub fn prime_generate_sync(
    bits: u32,
    safe: bool,
    add: Option<Uint8Array<'_>>,
    rem: Option<Uint8Array<'_>>,
) -> Result<BufferResult> {
    PrimeRequest::new(bits, safe, add, rem)?
        .generate()
        .map_err(Error::message)
}

#[op]
pub fn prime_generate_async<'js>(
    ctx: Ctx<'js>,
    bits: u32,
    safe: bool,
    add: Option<Uint8Array<'js>>,
    rem: Option<Uint8Array<'js>>,
) -> Result<Promise<'js>> {
    let request = PrimeRequest::new(bits, safe, add, rem)?;

    jobs::blocking(ctx, move || request.generate())
}

fn big_endian(candidate: &Uint8Array<'_>) -> Result<BigUint> {
    copy(candidate).map(|bytes| BigUint::from_bytes_be(&bytes))
}

/// `crypto.checkPrimeSync()`. `checks` of zero selects OpenSSL's default round count.
#[op]
pub fn prime_check_sync(candidate: Uint8Array<'_>, checks: u32) -> Result<bool> {
    prime::is_prime(&big_endian(&candidate)?, checks).map_err(Error::message)
}

#[op]
pub fn prime_check_async<'js>(
    ctx: Ctx<'js>,
    candidate: Uint8Array<'js>,
    checks: u32,
) -> Result<Promise<'js>> {
    let candidate = big_endian(&candidate)?;

    jobs::blocking(ctx, move || prime::is_prime(&candidate, checks))
}
