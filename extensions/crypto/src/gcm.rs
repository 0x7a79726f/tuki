//! AES-GCM as specified in NIST SP 800-38D. Web Crypto allows any non-empty IV length and
//! tags of 32 to 128 bits, which the ready-made AEAD crates do not, so the mode is built
//! here from the AES block cipher and GHASH.

use aes::cipher::{BlockCipherEncrypt, KeyInit};
use aes::{Aes128, Aes192, Aes256};
use ghash::GHash;
use ghash::universal_hash::UniversalHash;
use zeroize::Zeroizing;

pub(crate) const BLOCK: usize = 16;

pub(crate) enum Cipher {
    Aes128(Aes128),
    Aes192(Aes192),
    Aes256(Aes256),
}

impl Cipher {
    pub(crate) fn new(key: &[u8]) -> Result<Self, String> {
        let invalid = |_| "Invalid AES key length".to_owned();

        match key.len() {
            16 => Aes128::new_from_slice(key)
                .map(Self::Aes128)
                .map_err(invalid),
            24 => Aes192::new_from_slice(key)
                .map(Self::Aes192)
                .map_err(invalid),
            32 => Aes256::new_from_slice(key)
                .map(Self::Aes256)
                .map_err(invalid),
            _ => Err("Invalid AES key length".into()),
        }
    }

    pub(crate) fn encrypt(&self, block: &mut [u8; BLOCK]) {
        let block = block.into();

        match self {
            Self::Aes128(cipher) => cipher.encrypt_block(block),
            Self::Aes192(cipher) => cipher.encrypt_block(block),
            Self::Aes256(cipher) => cipher.encrypt_block(block),
        }
    }
}

fn length_block(first: u64, second: u64) -> [u8; BLOCK] {
    let mut block = [0; BLOCK];

    block[..8].copy_from_slice(&first.to_be_bytes());
    block[8..].copy_from_slice(&second.to_be_bytes());

    block
}

fn bits(bytes: usize) -> u64 {
    bytes as u64 * 8
}

struct Gcm {
    cipher: Cipher,
    hash_key: Zeroizing<[u8; BLOCK]>,
    initial_counter: [u8; BLOCK],
}

impl Gcm {
    fn new(key: &[u8], iv: &[u8]) -> Result<Self, String> {
        if iv.is_empty() {
            return Err("The AES-GCM IV must not be empty".into());
        }

        let cipher = Cipher::new(key)?;
        let mut hash_key = Zeroizing::new([0; BLOCK]);
        cipher.encrypt(&mut hash_key);

        // A 96-bit IV is used directly. Other lengths are hashed into the counter block.
        let initial_counter = if iv.len() == 12 {
            let mut counter = [0; BLOCK];
            counter[..12].copy_from_slice(iv);
            counter[15] = 1;
            counter
        } else {
            let mut hash = GHash::new(&(*hash_key).into());
            hash.update_padded(iv);
            hash.update(&[length_block(0, bits(iv.len())).into()]);
            hash.finalize().into()
        };

        Ok(Self {
            cipher,
            hash_key,
            initial_counter,
        })
    }

    /// GCTR starting at inc32(J0), applied in place.
    fn apply_keystream(&self, data: &mut [u8]) {
        let mut counter = self.initial_counter;

        for chunk in data.chunks_mut(BLOCK) {
            let value = u32::from_be_bytes([counter[12], counter[13], counter[14], counter[15]]);
            counter[12..].copy_from_slice(&value.wrapping_add(1).to_be_bytes());

            let mut keystream = counter;
            self.cipher.encrypt(&mut keystream);

            for (byte, key) in chunk.iter_mut().zip(keystream) {
                *byte ^= key;
            }
        }
    }

    fn tag(&self, additional_data: &[u8], ciphertext: &[u8], tag_len: usize) -> Vec<u8> {
        let mut hash = GHash::new(&(*self.hash_key).into());
        hash.update_padded(additional_data);
        hash.update_padded(ciphertext);
        hash.update(&[length_block(bits(additional_data.len()), bits(ciphertext.len())).into()]);

        let mut tag: [u8; BLOCK] = hash.finalize().into();
        let mut mask = self.initial_counter;
        self.cipher.encrypt(&mut mask);

        for (byte, key) in tag.iter_mut().zip(mask) {
            *byte ^= key;
        }

        tag[..tag_len].to_vec()
    }
}

/// The largest plaintext SP 800-38D allows, 2^39 - 256 bits.
pub(crate) const MAX_PLAINTEXT: u64 = ((1 << 39) - 256) / 8;

/// Returns the ciphertext followed by a `tag_len`-byte tag.
pub fn encrypt(
    key: &[u8],
    iv: &[u8],
    additional_data: &[u8],
    plaintext: &[u8],
    tag_len: usize,
) -> Result<Vec<u8>, String> {
    if plaintext.len() as u64 > MAX_PLAINTEXT {
        return Err("The plaintext is too long for AES-GCM".into());
    }

    let gcm = Gcm::new(key, iv)?;
    let mut output = Vec::new();
    output
        .try_reserve_exact(plaintext.len() + tag_len)
        .map_err(|_| "Array buffer allocation failed".to_owned())?;
    output.extend_from_slice(plaintext);

    gcm.apply_keystream(&mut output);

    let tag = gcm.tag(additional_data, &output, tag_len);
    output.extend_from_slice(&tag);

    Ok(output)
}

/// Verifies and removes the trailing `tag_len`-byte tag.
pub fn decrypt(
    key: &[u8],
    iv: &[u8],
    additional_data: &[u8],
    data: &[u8],
    tag_len: usize,
) -> Result<Vec<u8>, String> {
    let Some(ciphertext_len) = data.len().checked_sub(tag_len) else {
        return Err("The data is shorter than the AES-GCM tag".into());
    };

    if ciphertext_len as u64 > MAX_PLAINTEXT {
        return Err("The plaintext is too long for AES-GCM".into());
    }

    let gcm = Gcm::new(key, iv)?;
    let (ciphertext, tag) = data.split_at(ciphertext_len);
    let expected = gcm.tag(additional_data, ciphertext, tag_len);

    if !bool::from(subtle::ConstantTimeEq::ct_eq(expected.as_slice(), tag)) {
        return Err("The AES-GCM tag does not match".into());
    }

    let mut plaintext = ciphertext.to_vec();
    gcm.apply_keystream(&mut plaintext);

    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
            .collect()
    }

    // Test cases 2, 4 and 6 from "The Galois/Counter Mode of Operation (GCM)" by McGrew and
    // Viega, covering a 96-bit IV, additional data and a 480-bit IV.
    #[test]
    fn known_answers() {
        let zero_key = hex("00000000000000000000000000000000");
        let zero_iv = hex("000000000000000000000000");
        let block = hex("00000000000000000000000000000000");

        assert_eq!(
            encrypt(&zero_key, &zero_iv, &[], &block, 16).unwrap(),
            hex("0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf"),
        );

        let key = hex("feffe9928665731c6d6a8f9467308308");
        let plaintext = hex(concat!(
            "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72",
            "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
        ));
        let additional_data = hex("feedfacedeadbeeffeedfacedeadbeefabaddad2");

        let short_iv = hex("cafebabefacedbaddecaf888");
        let sealed = encrypt(&key, &short_iv, &additional_data, &plaintext, 16).unwrap();
        assert_eq!(
            sealed[plaintext.len()..],
            hex("5bc94fbc3221a5db94fae95ae7121a47")[..],
        );

        let long_iv = hex(concat!(
            "9313225df88406e555909c5aff5269aa6a7a9538534f7da1e4c303d2a318a728",
            "c3c0c95156809539fcf0e2429a6b525416aedbf5a0de6a57a637b39b",
        ));
        let sealed = encrypt(&key, &long_iv, &additional_data, &plaintext, 16).unwrap();
        assert_eq!(
            sealed[..plaintext.len()],
            hex(concat!(
                "8ce24998625615b603a033aca13fb894be9112a5c3a211a8ba262a3cca7e2ca7",
                "01e4a9a4fba43c90ccdcb281d48c7c6fd62875d2aca417034c34aee5",
            ))[..],
        );
        assert_eq!(
            sealed[plaintext.len()..],
            hex("619cc5aefffe0bfa462af43c1699d050")[..],
        );
        assert_eq!(
            decrypt(&key, &long_iv, &additional_data, &sealed, 16).unwrap(),
            plaintext
        );
    }

    #[test]
    fn truncated_tags_and_failures() {
        let key = [7; 32];
        let iv = [1; 16];
        let sealed = encrypt(&key, &iv, b"header", b"message", 4).unwrap();

        assert_eq!(sealed.len(), b"message".len() + 4);
        assert_eq!(
            decrypt(&key, &iv, b"header", &sealed, 4).unwrap(),
            b"message"
        );
        assert!(decrypt(&key, &iv, b"other", &sealed, 4).is_err());
        assert!(decrypt(&key, &iv, b"header", &sealed[..3], 4).is_err());
        assert!(encrypt(&key, &[], b"", b"", 16).is_err());
        assert!(encrypt(&[0; 15], &iv, b"", b"", 16).is_err());
    }
}
