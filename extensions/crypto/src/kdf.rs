//! PBKDF2, HKDF and scrypt key derivation.

use md5::Md5;
use pbkdf2::pbkdf2_hmac;
use sha1::Sha1;
use sha2::{Sha256, Sha384, Sha512};

use crate::digest::Algorithm;

fn allocate(len: usize) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();

    output
        .try_reserve_exact(len)
        .map_err(|_| "Array buffer allocation failed".to_owned())?;
    output.resize(len, 0);

    Ok(output)
}

/// PBKDF2 with HMAC. Callers validate Node's ranges. These checks keep native work
/// well-defined for any input.
pub fn pbkdf2(
    algorithm: Algorithm,
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    len: usize,
) -> Result<Vec<u8>, String> {
    if iterations == 0 || len == 0 {
        return Err("Deriving bits failed".to_owned());
    }

    let mut output = allocate(len)?;

    match algorithm {
        Algorithm::Md5 => pbkdf2_hmac::<Md5>(password, salt, iterations, &mut output),
        Algorithm::Sha1 => pbkdf2_hmac::<Sha1>(password, salt, iterations, &mut output),
        Algorithm::Sha256 => pbkdf2_hmac::<Sha256>(password, salt, iterations, &mut output),
        Algorithm::Sha384 => pbkdf2_hmac::<Sha384>(password, salt, iterations, &mut output),
        Algorithm::Sha512 => pbkdf2_hmac::<Sha512>(password, salt, iterations, &mut output),
    }

    Ok(output)
}

/// RFC 5869 HKDF. The output is limited to 255 digest blocks.
pub fn hkdf(
    algorithm: Algorithm,
    key: &[u8],
    salt: &[u8],
    info: &[u8],
    len: usize,
) -> Result<Vec<u8>, String> {
    if len > 255 * algorithm.output_len() {
        return Err("HKDF output length exceeds the RFC 5869 limit".to_owned());
    }
    let mut output = allocate(len)?;
    let result = match algorithm {
        Algorithm::Md5 => hkdf::Hkdf::<Md5>::new(Some(salt), key).expand(info, &mut output),
        Algorithm::Sha1 => hkdf::Hkdf::<Sha1>::new(Some(salt), key).expand(info, &mut output),
        Algorithm::Sha256 => hkdf::Hkdf::<Sha256>::new(Some(salt), key).expand(info, &mut output),
        Algorithm::Sha384 => hkdf::Hkdf::<Sha384>::new(Some(salt), key).expand(info, &mut output),
        Algorithm::Sha512 => hkdf::Hkdf::<Sha512>::new(Some(salt), key).expand(info, &mut output),
    };
    result.map_err(|_| "HKDF derivation failed".to_owned())?;
    Ok(output)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScryptError {
    /// `N` is not a power of two greater than one, or `r` or `p` is zero.
    InvalidParams,
    /// The parameters exceed a size limit or `maxmem`.
    MemoryLimit,
}

#[derive(Clone, Copy, Debug)]
pub struct ScryptParams {
    params: scrypt::Params,
    /// Bytes allocated by scrypt for `B` and `V`.
    memory: u64,
}

/// OpenSSL's rule that `r * p` stays below 2^30.
const SCRYPT_PR_MAX: u64 = (1 << 30) - 1;

/// Validate parameters with the same rules as OpenSSL's `EVP_PBE_scrypt_ex`, which
/// Node uses. `maxmem` bounds the bytes scrypt allocates.
pub fn scrypt_params(n: u64, r: u32, p: u32, maxmem: u64) -> Result<ScryptParams, ScryptError> {
    let (r, p) = (u64::from(r), u64::from(p));

    if r == 0 || p == 0 || n < 2 || !n.is_power_of_two() {
        return Err(ScryptError::InvalidParams);
    }

    if p > SCRYPT_PR_MAX / r {
        return Err(ScryptError::MemoryLimit);
    }

    // RFC 7914 requires N < 2^(128 * r / 8).
    if 16 * r <= 63 && n >= 1 << (16 * r) {
        return Err(ScryptError::MemoryLimit);
    }

    let block_len = p * 128 * r;

    if block_len > i32::MAX as u64 {
        return Err(ScryptError::MemoryLimit);
    }

    let vector_len = (n + 2)
        .checked_mul(128 * r)
        .ok_or(ScryptError::MemoryLimit)?;
    let memory = block_len
        .checked_add(vector_len)
        .ok_or(ScryptError::MemoryLimit)?;

    if memory > maxmem || usize::try_from(memory).is_err() {
        return Err(ScryptError::MemoryLimit);
    }

    let log_n = n.trailing_zeros() as u8;
    let params =
        scrypt::Params::new(log_n, r as u32, p as u32).map_err(|_| ScryptError::MemoryLimit)?;

    Ok(ScryptParams { params, memory })
}

/// Derive a scrypt key. A zero-length output is valid and returns no bytes.
pub fn scrypt(
    password: &[u8],
    salt: &[u8],
    params: ScryptParams,
    len: usize,
) -> Result<Vec<u8>, String> {
    let mut output = allocate(len)?;

    if len == 0 {
        return Ok(output);
    }

    // The scrypt crate allocates its working memory infallibly. Reserve the same
    // amount first so an unsatisfiable `maxmem` fails as an error instead of
    // aborting the process. Overcommitting allocators can still accept it.
    let working = usize::try_from(params.memory)
        .map_err(|_| "Invalid scrypt params: memory limit exceeded".to_owned())?;
    let mut probe = Vec::<u8>::new();

    probe
        .try_reserve_exact(working)
        .map_err(|_| "Invalid scrypt params: memory allocation failed".to_owned())?;
    drop(probe);

    scrypt::scrypt(password, salt, &params.params, &mut output)
        .map_err(|_| "Invalid scrypt output length".to_owned())?;

    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    // RFC 6070 PBKDF2-HMAC-SHA1 test vectors.
    #[test]
    fn pbkdf2_matches_rfc_6070() {
        let cases = [
            (1, "0c60c80f961f0e71f3a9b524af6012062fe037a6"),
            (2, "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957"),
            (4096, "4b007901b765489abead49d926f721d065a429c1"),
        ];

        for (iterations, expected) in cases {
            let key = pbkdf2(Algorithm::Sha1, b"password", b"salt", iterations, 20).unwrap();

            assert_eq!(hex(&key), expected);
        }

        let key = pbkdf2(
            Algorithm::Sha1,
            b"passwordPASSWORDpassword",
            b"saltSALTsaltSALTsaltSALTsaltSALTsalt",
            4096,
            25,
        )
        .unwrap();

        assert_eq!(
            hex(&key),
            "3d2eec4fe41c849b80c8d83662c0e44a8b291a964cf2f07038"
        );
    }

    // RFC 7914 section 11 PBKDF2-HMAC-SHA256 vector.
    #[test]
    fn pbkdf2_sha256_matches_rfc_7914() {
        let key = pbkdf2(Algorithm::Sha256, b"passwd", b"salt", 1, 64).unwrap();

        assert_eq!(
            hex(&key),
            "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc\
             49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"
        );
    }

    #[test]
    fn pbkdf2_rejects_empty_output_and_zero_iterations() {
        assert!(pbkdf2(Algorithm::Sha1, b"p", b"s", 1, 0).is_err());
        assert!(pbkdf2(Algorithm::Sha1, b"p", b"s", 0, 20).is_err());
    }

    struct ScryptVector {
        password: &'static [u8],
        salt: &'static [u8],
        n: u64,
        r: u32,
        p: u32,
        expected: &'static str,
    }

    // RFC 7914 section 12 test vectors.
    #[test]
    fn scrypt_matches_rfc_7914() {
        let vectors = [
            ScryptVector {
                password: b"",
                salt: b"",
                n: 16,
                r: 1,
                p: 1,
                expected: "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442\
                 fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906",
            },
            ScryptVector {
                password: b"password",
                salt: b"NaCl",
                n: 1024,
                r: 8,
                p: 16,
                expected: "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b373162\
                 2eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640",
            },
            ScryptVector {
                password: b"pleaseletmein",
                salt: b"SodiumChloride",
                n: 16384,
                r: 8,
                p: 1,
                expected: "7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2\
                 d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887",
            },
        ];

        for vector in vectors {
            let params = scrypt_params(vector.n, vector.r, vector.p, 32 << 20).unwrap();
            let key = scrypt(vector.password, vector.salt, params, 64).unwrap();

            assert_eq!(hex(&key), vector.expected);
        }
    }

    #[test]
    fn scrypt_parameters_follow_openssl_limits() {
        let maxmem = 32 << 20;

        assert_eq!(
            scrypt_params(3, 8, 1, maxmem).unwrap_err(),
            ScryptError::InvalidParams
        );
        assert_eq!(
            scrypt_params(1, 8, 1, maxmem).unwrap_err(),
            ScryptError::InvalidParams
        );
        assert_eq!(
            scrypt_params(16, 0, 1, maxmem).unwrap_err(),
            ScryptError::InvalidParams
        );
        assert_eq!(
            scrypt_params(16, 1 << 15, 1 << 15, maxmem).unwrap_err(),
            ScryptError::MemoryLimit
        );
        assert_eq!(
            scrypt_params(1 << 16, 1, 1, u64::MAX).unwrap_err(),
            ScryptError::MemoryLimit
        );
        assert_eq!(
            scrypt_params(1 << 20, 8, 1, maxmem).unwrap_err(),
            ScryptError::MemoryLimit
        );
        assert_eq!(
            scrypt_params(u64::MAX / 2 + 1, u32::MAX, u32::MAX, u64::MAX).unwrap_err(),
            ScryptError::MemoryLimit
        );
        assert!(scrypt_params(1 << 14, 8, 1, maxmem).is_ok());
    }

    #[test]
    fn scrypt_allows_empty_output() {
        let params = scrypt_params(16, 1, 1, 32 << 20).unwrap();

        assert!(scrypt(b"p", b"s", params, 0).unwrap().is_empty());
    }
}

#[cfg(test)]
mod hkdf_tests {
    use super::*;

    #[test]
    fn rfc_5869_sha256_case_1() {
        let key = [0x0b; 22];
        let salt: Vec<u8> = (0..13).collect();
        let info: Vec<u8> = (0xf0..=0xf9).collect();
        let expected =
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";
        let result = hkdf(Algorithm::Sha256, &key, &salt, &info, 42).unwrap();
        let hex: String = result.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, expected);
        assert!(hkdf(Algorithm::Sha256, &key, &salt, &info, 255 * 32 + 1).is_err());
    }

    #[test]
    fn md5_matches_openssl() {
        let result = hkdf(Algorithm::Md5, b"key", b"salt", b"info", 16).unwrap();
        let hex: String = result.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "edd053d0030729baf813c1e0f0e9941d");
    }
}
