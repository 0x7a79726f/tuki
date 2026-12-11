//! Hash and HMAC primitives backed by the RustCrypto implementations.

use hmac::{Hmac, KeyInit, Mac as _};
use md5::Md5;
use sha1::Sha1;
use sha2::{Digest as _, Sha256, Sha384, Sha512};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Algorithm {
    Md5,
    Sha1,
    Sha256,
    Sha384,
    Sha512,
}

/// OpenSSL names that Node accepts for the supported digests. Matching ignores ASCII case.
/// MD5 and SHA-1 are kept for compatibility with existing protocols and file formats.
const NAMES: [(&str, Algorithm); 25] = [
    ("md5", Algorithm::Md5),
    ("rsa-md5", Algorithm::Md5),
    ("md5withrsaencryption", Algorithm::Md5),
    ("ssl3-md5", Algorithm::Md5),
    ("sha1", Algorithm::Sha1),
    ("sha-1", Algorithm::Sha1),
    ("rsa-sha1", Algorithm::Sha1),
    ("rsa-sha1-2", Algorithm::Sha1),
    ("sha1withrsaencryption", Algorithm::Sha1),
    ("ssl3-sha1", Algorithm::Sha1),
    ("sha256", Algorithm::Sha256),
    ("sha-256", Algorithm::Sha256),
    ("sha2-256", Algorithm::Sha256),
    ("rsa-sha256", Algorithm::Sha256),
    ("sha256withrsaencryption", Algorithm::Sha256),
    ("sha384", Algorithm::Sha384),
    ("sha-384", Algorithm::Sha384),
    ("sha2-384", Algorithm::Sha384),
    ("rsa-sha384", Algorithm::Sha384),
    ("sha384withrsaencryption", Algorithm::Sha384),
    ("sha512", Algorithm::Sha512),
    ("sha-512", Algorithm::Sha512),
    ("sha2-512", Algorithm::Sha512),
    ("rsa-sha512", Algorithm::Sha512),
    ("sha512withrsaencryption", Algorithm::Sha512),
];

impl Algorithm {
    pub fn parse(name: &str) -> Option<Self> {
        NAMES
            .iter()
            .find(|(candidate, _)| candidate.eq_ignore_ascii_case(name))
            .map(|(_, algorithm)| *algorithm)
    }

    pub fn output_len(self) -> usize {
        match self {
            Self::Md5 => 16,
            Self::Sha1 => 20,
            Self::Sha256 => 32,
            Self::Sha384 => 48,
            Self::Sha512 => 64,
        }
    }

    pub fn digest(self, data: &[u8]) -> Vec<u8> {
        match self {
            Self::Md5 => Md5::digest(data).to_vec(),
            Self::Sha1 => Sha1::digest(data).to_vec(),
            Self::Sha256 => Sha256::digest(data).to_vec(),
            Self::Sha384 => Sha384::digest(data).to_vec(),
            Self::Sha512 => Sha512::digest(data).to_vec(),
        }
    }
}

/// Incremental state for `createHash()`, `createHmac()`, and one-shot MACs.
#[derive(Clone)]
pub enum Digest {
    Md5(Md5),
    Sha1(Sha1),
    Sha256(Sha256),
    Sha384(Sha384),
    Sha512(Sha512),
    HmacMd5(Hmac<Md5>),
    HmacSha1(Hmac<Sha1>),
    HmacSha256(Hmac<Sha256>),
    HmacSha384(Hmac<Sha384>),
    HmacSha512(Hmac<Sha512>),
}

impl Digest {
    pub fn hash(algorithm: Algorithm) -> Self {
        match algorithm {
            Algorithm::Md5 => Self::Md5(Md5::new()),
            Algorithm::Sha1 => Self::Sha1(Sha1::new()),
            Algorithm::Sha256 => Self::Sha256(Sha256::new()),
            Algorithm::Sha384 => Self::Sha384(Sha384::new()),
            Algorithm::Sha512 => Self::Sha512(Sha512::new()),
        }
    }

    pub fn hmac(algorithm: Algorithm, key: &[u8]) -> Self {
        // HMAC accepts keys of any length. Longer keys are hashed first.
        fn keyed<M: KeyInit>(key: &[u8]) -> M {
            match M::new_from_slice(key) {
                Ok(mac) => mac,
                Err(_) => unreachable!("HMAC accepts keys of any length"),
            }
        }

        match algorithm {
            Algorithm::Md5 => Self::HmacMd5(keyed(key)),
            Algorithm::Sha1 => Self::HmacSha1(keyed(key)),
            Algorithm::Sha256 => Self::HmacSha256(keyed(key)),
            Algorithm::Sha384 => Self::HmacSha384(keyed(key)),
            Algorithm::Sha512 => Self::HmacSha512(keyed(key)),
        }
    }

    pub fn update(&mut self, data: &[u8]) {
        match self {
            Self::Md5(state) => state.update(data),
            Self::Sha1(state) => state.update(data),
            Self::Sha256(state) => state.update(data),
            Self::Sha384(state) => state.update(data),
            Self::Sha512(state) => state.update(data),
            Self::HmacMd5(state) => state.update(data),
            Self::HmacSha1(state) => state.update(data),
            Self::HmacSha256(state) => state.update(data),
            Self::HmacSha384(state) => state.update(data),
            Self::HmacSha512(state) => state.update(data),
        }
    }

    pub fn finalize(self) -> Vec<u8> {
        match self {
            Self::Md5(state) => state.finalize().to_vec(),
            Self::Sha1(state) => state.finalize().to_vec(),
            Self::Sha256(state) => state.finalize().to_vec(),
            Self::Sha384(state) => state.finalize().to_vec(),
            Self::Sha512(state) => state.finalize().to_vec(),
            Self::HmacMd5(state) => state.finalize().into_bytes().to_vec(),
            Self::HmacSha1(state) => state.finalize().into_bytes().to_vec(),
            Self::HmacSha256(state) => state.finalize().into_bytes().to_vec(),
            Self::HmacSha384(state) => state.finalize().into_bytes().to_vec(),
            Self::HmacSha512(state) => state.finalize().into_bytes().to_vec(),
        }
    }

    /// Compare a MAC in constant time. Hash states never verify.
    pub fn verify(self, tag: &[u8]) -> bool {
        let result = match self {
            Self::HmacMd5(state) => state.verify_slice(tag),
            Self::HmacSha1(state) => state.verify_slice(tag),
            Self::HmacSha256(state) => state.verify_slice(tag),
            Self::HmacSha384(state) => state.verify_slice(tag),
            Self::HmacSha512(state) => state.verify_slice(tag),
            _ => return false,
        };

        result.is_ok()
    }
}

pub fn hmac(algorithm: Algorithm, key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Digest::hmac(algorithm, key);

    mac.update(data);
    mac.finalize()
}

pub fn hmac_verify(algorithm: Algorithm, key: &[u8], data: &[u8], tag: &[u8]) -> bool {
    let mut mac = Digest::hmac(algorithm, key);

    mac.update(data);
    mac.verify(tag)
}

/// Compare equal-length inputs without data-dependent branches.
pub fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    use subtle::ConstantTimeEq;

    left.len() == right.len() && bool::from(left.ct_eq(right))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
            .collect()
    }

    // FIPS 180-4 examples and RFC 1321 test suite.
    #[test]
    fn digests_match_published_vectors() {
        let cases = [
            (Algorithm::Md5, "", "d41d8cd98f00b204e9800998ecf8427e"),
            (Algorithm::Md5, "abc", "900150983cd24fb0d6963f7d28e17f72"),
            (
                Algorithm::Sha1,
                "abc",
                "a9993e364706816aba3e25717850c26c9cd0d89d",
            ),
            (
                Algorithm::Sha256,
                "abc",
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ),
            (
                Algorithm::Sha256,
                "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
                "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
            ),
            (
                Algorithm::Sha384,
                "abc",
                "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed\
                 8086072ba1e7cc2358baeca134c825a7",
            ),
            (
                Algorithm::Sha512,
                "abc",
                "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a\
                 2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
            ),
        ];

        for (algorithm, input, expected) in cases {
            assert_eq!(hex(&algorithm.digest(input.as_bytes())), expected);
            assert_eq!(algorithm.digest(b"").len(), algorithm.output_len());
        }
    }

    #[test]
    fn incremental_and_copied_states_match_one_shot() {
        let mut state = Digest::hash(Algorithm::Sha256);

        state.update(b"ab");

        let copy = state.clone();

        state.update(b"c");

        assert_eq!(state.finalize(), Algorithm::Sha256.digest(b"abc"));
        assert_eq!(copy.finalize(), Algorithm::Sha256.digest(b"ab"));
    }

    // RFC 4231 test cases 1, 2, and 6 and RFC 2202 test case 2.
    #[test]
    fn hmac_matches_published_vectors() {
        let key = unhex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b");
        let long_key = vec![0xaa; 131];
        let long_message = b"Test Using Larger Than Block-Size Key - Hash Key First";

        assert_eq!(
            hex(&hmac(Algorithm::Sha256, &key, b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(
            hex(&hmac(
                Algorithm::Sha384,
                b"Jefe",
                b"what do ya want for nothing?"
            )),
            "af45d2e376484031617f78d2b58a6b1b9c7ef464f5a01b47e42ec3736322445e\
             8e2240ca5e69e2c78b3239ecfab21649"
        );
        assert_eq!(
            hex(&hmac(Algorithm::Sha512, &long_key, long_message)),
            "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f352\
             6b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598"
        );
        assert_eq!(
            hex(&hmac(
                Algorithm::Sha1,
                b"Jefe",
                b"what do ya want for nothing?"
            )),
            "effcdf6ae5eb2fa2d27416d5f184df9c259a7c79"
        );
        assert_eq!(
            hex(&hmac(
                Algorithm::Md5,
                b"Jefe",
                b"what do ya want for nothing?"
            )),
            "750c783e6ab0b503eaa86e310a5db738"
        );
    }

    #[test]
    fn hmac_verification_rejects_modified_and_truncated_tags() {
        let tag = hmac(Algorithm::Sha256, b"key", b"data");
        let mut modified = tag.clone();

        modified[31] ^= 1;

        assert!(hmac_verify(Algorithm::Sha256, b"key", b"data", &tag));
        assert!(!hmac_verify(Algorithm::Sha256, b"key", b"data", &modified));
        assert!(!hmac_verify(Algorithm::Sha256, b"key", b"data", &tag[..31]));
        assert!(!Digest::hash(Algorithm::Sha256).verify(&tag));
    }

    #[test]
    fn names_follow_node_aliases() {
        assert_eq!(Algorithm::parse("SHA-256"), Some(Algorithm::Sha256));
        assert_eq!(Algorithm::parse("RSA-SHA1-2"), Some(Algorithm::Sha1));
        assert_eq!(
            Algorithm::parse("sha512WithRSAEncryption"),
            Some(Algorithm::Sha512)
        );
        assert_eq!(Algorithm::parse("md5-sha1"), None);
        assert_eq!(Algorithm::parse("sha224"), None);
        assert_eq!(Algorithm::parse(""), None);
    }

    #[test]
    fn constant_time_comparison_requires_equal_lengths() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
        assert!(constant_time_eq(b"", b""));
    }
}
