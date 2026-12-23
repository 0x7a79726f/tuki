//! Symmetric ciphers for `node:crypto`: AES block modes, AES-GCM and ChaCha20-Poly1305.
//!
//! Block and stream modes use the RustCrypto mode crates. The streaming authenticated modes
//! use the `aes`, `ghash`, `chacha20` and `poly1305` primitives directly so updates return
//! bytes immediately, as Node's `Cipher` and `Decipher` do.

use aes::cipher::{
    Block, BlockModeDecrypt, BlockModeEncrypt, BlockSizeUser, KeyInit, KeyIvInit, StreamCipher,
    StreamCipherSeek, consts::U16,
};
use aes::{Aes128, Aes192, Aes256};
use chacha20::ChaCha20;
use ghash::GHash;
use ghash::universal_hash::UniversalHash as _;
use poly1305::Poly1305;
use tuki_core::bytes::with_bytes;
use tuki_core::op;
use tuki_core::values::{self, Ctx, Error, NativeObject, Result, Uint8Array};
use zeroize::Zeroizing;

use crate::digest::constant_time_eq;
use crate::gcm::MAX_PLAINTEXT as MAX_GCM_DATA;

const BLOCK: usize = 16;
const CHACHA_BLOCK: usize = 64;
// The cipher crate reserves block counter 0 for the Poly1305 key and requires a free
// counter block to detect the end of the IETF ChaCha20 keystream.
const MAX_CHACHA_DATA: u64 = ((u32::MAX as u64) - 1) * CHACHA_BLOCK as u64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Cbc,
    Ctr,
    Gcm,
    Ecb,
    Cfb,
    Ofb,
    Chacha20Poly1305,
}

#[derive(Clone, Copy)]
struct Spec {
    mode: Mode,
    key_len: usize,
}

fn spec(name: &str) -> Option<Spec> {
    let lower = name.to_ascii_lowercase();
    let (prefix, rest) = match lower.split_once('-') {
        Some(parts) => parts,
        None => {
            // OpenSSL also accepts bare names such as aes128 for aes-128-cbc.
            return match lower.as_str() {
                "aes128" => Some(Spec {
                    mode: Mode::Cbc,
                    key_len: 16,
                }),
                "aes192" => Some(Spec {
                    mode: Mode::Cbc,
                    key_len: 24,
                }),
                "aes256" => Some(Spec {
                    mode: Mode::Cbc,
                    key_len: 32,
                }),
                "chacha20-poly1305" => Some(Spec {
                    mode: Mode::Chacha20Poly1305,
                    key_len: 32,
                }),
                _ => None,
            };
        }
    };

    if prefix == "chacha20" && rest == "poly1305" {
        return Some(Spec {
            mode: Mode::Chacha20Poly1305,
            key_len: 32,
        });
    }

    if prefix != "aes" {
        return None;
    }

    let (bits, mode_name) = rest.split_once('-')?;
    let key_len = match bits {
        "128" => 16,
        "192" => 24,
        "256" => 32,
        _ => return None,
    };
    let mode = match mode_name {
        "cbc" => Mode::Cbc,
        "ctr" => Mode::Ctr,
        "gcm" => Mode::Gcm,
        "ecb" => Mode::Ecb,
        "cfb" => Mode::Cfb,
        "ofb" => Mode::Ofb,
        _ => return None,
    };

    Some(Spec { mode, key_len })
}

#[derive(Clone, Copy, Debug)]
enum FaultKind {
    Error,
    Type,
    Range,
}

#[derive(Debug)]
struct Fault {
    kind: FaultKind,
    code: Option<&'static str>,
    message: String,
}

impl Fault {
    fn error(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind: FaultKind::Error,
            code: Some(code),
            message: message.into(),
        }
    }

    fn message(message: impl Into<String>) -> Self {
        Self {
            kind: FaultKind::Error,
            code: None,
            message: message.into(),
        }
    }

    fn type_error(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind: FaultKind::Type,
            code: Some(code),
            message: message.into(),
        }
    }

    fn range_error(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind: FaultKind::Range,
            code: Some(code),
            message: message.into(),
        }
    }

    fn into_js(self) -> values::Error {
        let mut error = match self.kind {
            FaultKind::Error => Error::message(self.message),
            FaultKind::Type => Error::type_error(self.message),
            FaultKind::Range => Error::range_error(self.message),
        };

        if let Some(code) = self.code {
            error = error.with_code(code);
        }

        error
    }
}

fn wrong_final_block() -> Fault {
    Fault::error(
        "ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH",
        "wrong final block length",
    )
}

fn unsupported_state() -> Fault {
    Fault::message("Trying to add data in unsupported state")
}

fn invalid_state() -> Fault {
    Fault::error("ERR_CRYPTO_INVALID_STATE", "Invalid state")
}

fn invalid_state_operation(operation: &str) -> Fault {
    Fault::error(
        "ERR_CRYPTO_INVALID_STATE",
        format!("Invalid state for operation {operation}"),
    )
}

fn auth_failed() -> Fault {
    Fault::message("Unsupported state or unable to authenticate data")
}

fn bad_decrypt() -> Fault {
    Fault::error("ERR_OSSL_BAD_DECRYPT", "bad decrypt")
}

fn gcm_data_too_long() -> Fault {
    Fault::error(
        "ERR_CRYPTO_OPERATION_FAILED",
        "The plaintext is too long for AES-GCM",
    )
}

fn chacha_data_too_long() -> Fault {
    Fault::error(
        "ERR_CRYPTO_OPERATION_FAILED",
        "The plaintext is too long for ChaCha20-Poly1305",
    )
}

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

fn bytes<'js>(ctx: Ctx<'js>, data: Vec<u8>) -> Result<Uint8Array<'js>> {
    Uint8Array::new(ctx, &data)
}

fn process_block<M: BlockModeEncrypt<BlockSize = U16>>(state: &mut M, data: &mut [u8; BLOCK]) {
    let mut block = Block::<M>::default();
    block[..].copy_from_slice(data);
    state.encrypt_block(&mut block);
    data.copy_from_slice(&block[..]);
}

fn decrypt_block<M: BlockModeDecrypt<BlockSize = U16>>(state: &mut M, data: &mut [u8; BLOCK]) {
    let mut block = Block::<M>::default();
    block[..].copy_from_slice(data);
    state.decrypt_block(&mut block);
    data.copy_from_slice(&block[..]);
}

macro_rules! block_mode_enum {
    ($name:ident, $module:ident, $kind:ident, $function:ident) => {
        enum $name {
            Aes128($module::$kind<Aes128>),
            Aes192($module::$kind<Aes192>),
            Aes256($module::$kind<Aes256>),
        }

        impl $name {
            fn new(key: &[u8], iv: &[u8]) -> std::result::Result<Self, Fault> {
                let invalid =
                    || Fault::type_error("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");

                match key.len() {
                    16 => Ok(Self::Aes128(
                        $module::$kind::<Aes128>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    24 => Ok(Self::Aes192(
                        $module::$kind::<Aes192>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    32 => Ok(Self::Aes256(
                        $module::$kind::<Aes256>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    _ => Err(Fault::range_error(
                        "ERR_CRYPTO_INVALID_KEYLEN",
                        "Invalid key length",
                    )),
                }
            }

            fn process(&mut self, block: &mut [u8; BLOCK]) {
                match self {
                    Self::Aes128(state) => $function(state, block),
                    Self::Aes192(state) => $function(state, block),
                    Self::Aes256(state) => $function(state, block),
                }
            }
        }
    };
}

// ECB has no IV, so its constructor comes from KeyInit rather than KeyIvInit.
macro_rules! ecb_mode_enum {
    ($name:ident, $kind:ident, $function:ident) => {
        enum $name {
            Aes128(ecb::$kind<Aes128>),
            Aes192(ecb::$kind<Aes192>),
            Aes256(ecb::$kind<Aes256>),
        }

        impl $name {
            fn new(key: &[u8]) -> std::result::Result<Self, Fault> {
                let invalid =
                    || Fault::range_error("ERR_CRYPTO_INVALID_KEYLEN", "Invalid key length");

                match key.len() {
                    16 => Ok(Self::Aes128(
                        ecb::$kind::<Aes128>::new_from_slice(key).map_err(|_| invalid())?,
                    )),
                    24 => Ok(Self::Aes192(
                        ecb::$kind::<Aes192>::new_from_slice(key).map_err(|_| invalid())?,
                    )),
                    32 => Ok(Self::Aes256(
                        ecb::$kind::<Aes256>::new_from_slice(key).map_err(|_| invalid())?,
                    )),
                    _ => Err(invalid()),
                }
            }

            fn process(&mut self, block: &mut [u8; BLOCK]) {
                match self {
                    Self::Aes128(state) => $function(state, block),
                    Self::Aes192(state) => $function(state, block),
                    Self::Aes256(state) => $function(state, block),
                }
            }
        }
    };
}

block_mode_enum!(CbcEncrypt, cbc, Encryptor, process_block);
block_mode_enum!(CbcDecrypt, cbc, Decryptor, decrypt_block);
ecb_mode_enum!(EcbEncrypt, Encryptor, process_block);
ecb_mode_enum!(EcbDecrypt, Decryptor, decrypt_block);

enum BlockCipher {
    CbcEncrypt(CbcEncrypt),
    CbcDecrypt(CbcDecrypt),
    EcbEncrypt(EcbEncrypt),
    EcbDecrypt(EcbDecrypt),
}

struct BlockState {
    cipher: BlockCipher,
    encrypt: bool,
    auto_padding: bool,
    pending: Vec<u8>,
    finalized: bool,
}

impl BlockState {
    fn update(&mut self, data: &[u8]) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(unsupported_state());
        }

        let mut input = std::mem::take(&mut self.pending);
        input.extend_from_slice(data);

        let blocks = input.len() / BLOCK;
        let mut output = Vec::new();
        let keep_last = !self.encrypt && self.auto_padding && blocks > 0;
        let process_blocks = if keep_last { blocks - 1 } else { blocks };

        if process_blocks > 0 {
            output.extend_from_slice(&input[..process_blocks * BLOCK]);
            for block in output.as_chunks_mut::<BLOCK>().0 {
                self.cipher.process(block);
            }
        }

        self.pending = input[process_blocks * BLOCK..].to_vec();

        Ok(output)
    }

    fn finalize(&mut self) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(invalid_state());
        }

        self.finalized = true;
        let mut pending = std::mem::take(&mut self.pending);

        if self.encrypt {
            if self.auto_padding {
                let pad = BLOCK - (pending.len() % BLOCK);
                pending.resize(pending.len() + pad, pad as u8);

                for block in pending.as_chunks_mut::<BLOCK>().0 {
                    self.cipher.process(block);
                }

                return Ok(pending);
            }

            if !pending.is_empty() {
                return Err(wrong_final_block());
            }

            return Ok(Vec::new());
        }

        if self.auto_padding {
            if pending.len() != BLOCK {
                return Err(wrong_final_block());
            }

            let mut block = [0u8; BLOCK];
            block.copy_from_slice(&pending);
            self.cipher.process(&mut block);

            let pad = block[BLOCK - 1];
            let pad_len = pad as usize;
            let mut invalid = u8::from(pad == 0 || pad_len > BLOCK);
            let start = BLOCK.saturating_sub(pad_len);

            for (index, byte) in block.iter().enumerate() {
                let mask = ((index >= start) as u8).wrapping_neg();
                invalid |= (*byte ^ pad) & mask;
            }

            if invalid != 0 {
                return Err(bad_decrypt());
            }

            Ok(block[..BLOCK - pad_len].to_vec())
        } else {
            if !pending.is_empty() {
                return Err(wrong_final_block());
            }

            Ok(Vec::new())
        }
    }
}

impl BlockCipher {
    fn process(&mut self, block: &mut [u8; BLOCK]) {
        match self {
            Self::CbcEncrypt(state) => state.process(block),
            Self::CbcDecrypt(state) => state.process(block),
            Self::EcbEncrypt(state) => state.process(block),
            Self::EcbDecrypt(state) => state.process(block),
        }
    }
}

macro_rules! stream_mode_enum {
    ($name:ident, $module:ident, $kind:ident) => {
        enum $name {
            Aes128($module::$kind<Aes128>),
            Aes192($module::$kind<Aes192>),
            Aes256($module::$kind<Aes256>),
        }

        impl $name {
            fn new(key: &[u8], iv: &[u8]) -> std::result::Result<Self, Fault> {
                let invalid =
                    || Fault::type_error("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");

                match key.len() {
                    16 => Ok(Self::Aes128(
                        $module::$kind::<Aes128>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    24 => Ok(Self::Aes192(
                        $module::$kind::<Aes192>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    32 => Ok(Self::Aes256(
                        $module::$kind::<Aes256>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    _ => Err(Fault::range_error(
                        "ERR_CRYPTO_INVALID_KEYLEN",
                        "Invalid key length",
                    )),
                }
            }

            fn apply(&mut self, data: &mut [u8]) -> std::result::Result<(), Fault> {
                let result = match self {
                    Self::Aes128(state) => state.try_apply_keystream(data),
                    Self::Aes192(state) => state.try_apply_keystream(data),
                    Self::Aes256(state) => state.try_apply_keystream(data),
                };

                result.map_err(|_| Fault::message("Cipher update failed"))
            }
        }
    };
}

macro_rules! cfb_mode_enum {
    ($name:ident, $kind:ident, $method:ident) => {
        enum $name {
            Aes128(cfb_mode::$kind<Aes128>),
            Aes192(cfb_mode::$kind<Aes192>),
            Aes256(cfb_mode::$kind<Aes256>),
        }

        impl $name {
            fn new(key: &[u8], iv: &[u8]) -> std::result::Result<Self, Fault> {
                let invalid =
                    || Fault::type_error("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");

                match key.len() {
                    16 => Ok(Self::Aes128(
                        cfb_mode::$kind::<Aes128>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    24 => Ok(Self::Aes192(
                        cfb_mode::$kind::<Aes192>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    32 => Ok(Self::Aes256(
                        cfb_mode::$kind::<Aes256>::new_from_slices(key, iv)
                            .map_err(|_| invalid())?,
                    )),
                    _ => Err(Fault::range_error(
                        "ERR_CRYPTO_INVALID_KEYLEN",
                        "Invalid key length",
                    )),
                }
            }

            fn apply(&mut self, data: &mut [u8]) {
                match self {
                    Self::Aes128(state) => state.$method(data),
                    Self::Aes192(state) => state.$method(data),
                    Self::Aes256(state) => state.$method(data),
                }
            }
        }
    };
}

stream_mode_enum!(CtrMode, ctr, Ctr128BE);
stream_mode_enum!(OfbMode, ofb, Ofb);
cfb_mode_enum!(CfbEncrypt, BufEncryptor, encrypt);
cfb_mode_enum!(CfbDecrypt, BufDecryptor, decrypt);

enum StreamMode {
    Ctr(CtrMode),
    Ofb(OfbMode),
    CfbEncrypt(CfbEncrypt),
    CfbDecrypt(CfbDecrypt),
}

impl StreamMode {
    fn apply(&mut self, data: &mut [u8]) -> std::result::Result<(), Fault> {
        match self {
            Self::Ctr(state) => state.apply(data),
            Self::Ofb(state) => state.apply(data),
            Self::CfbEncrypt(state) => {
                state.apply(data);
                Ok(())
            }
            Self::CfbDecrypt(state) => {
                state.apply(data);
                Ok(())
            }
        }
    }
}

struct StreamState {
    mode: StreamMode,
    finalized: bool,
}

impl StreamState {
    fn update(&mut self, data: &[u8]) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(unsupported_state());
        }

        let mut output = data.to_vec();
        self.mode.apply(&mut output)?;

        Ok(output)
    }

    fn finalize(&mut self) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(invalid_state());
        }

        self.finalized = true;

        Ok(Vec::new())
    }
}

/// Hash a stream in 16-byte blocks, padding only when the message ends.
struct BlockHash<H> {
    hash: H,
    pending: [u8; BLOCK],
    pending_len: usize,
}

impl<H: poly1305::universal_hash::UniversalHash + BlockSizeUser<BlockSize = U16>> BlockHash<H> {
    fn new(hash: H) -> Self {
        Self {
            hash,
            pending: [0; BLOCK],
            pending_len: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        if self.pending_len != 0 {
            let take = (BLOCK - self.pending_len).min(data.len());
            self.pending[self.pending_len..self.pending_len + take].copy_from_slice(&data[..take]);
            self.pending_len += take;
            data = &data[take..];

            if self.pending_len == BLOCK {
                self.hash.update_padded(&self.pending);
                self.pending_len = 0;
            }
        }

        let blocks = data.len() / BLOCK;

        if blocks > 0 {
            self.hash.update_padded(&data[..blocks * BLOCK]);
            data = &data[blocks * BLOCK..];
        }

        if !data.is_empty() {
            self.pending[..data.len()].copy_from_slice(data);
            self.pending_len = data.len();
        }
    }

    fn pad(&mut self) {
        if self.pending_len != 0 {
            let mut block = [0u8; BLOCK];
            block[..self.pending_len].copy_from_slice(&self.pending[..self.pending_len]);
            self.hash.update_padded(&block);
            self.pending_len = 0;
        }
    }

    fn update_full(&mut self, block: &[u8; BLOCK]) {
        self.hash.update_padded(block);
    }

    fn finalize(self) -> [u8; BLOCK] {
        let tag = self.hash.finalize();
        let mut output = [0u8; BLOCK];
        output.copy_from_slice(&tag);
        output
    }
}

struct GcmState {
    cipher: crate::gcm::Cipher,
    hash: Option<BlockHash<GHash>>,
    j0: [u8; BLOCK],
    counter: [u8; BLOCK],
    keystream: [u8; BLOCK],
    keystream_pos: usize,
    aad_len: u64,
    data_len: u64,
    aad_finished: bool,
    encrypt: bool,
    tag_len: usize,
    auth_tag: Option<Vec<u8>>,
    expected_tag: Option<Vec<u8>>,
    finalized: bool,
}

impl GcmState {
    fn new(
        encrypt: bool,
        key: &[u8],
        iv: &[u8],
        tag_len: usize,
    ) -> std::result::Result<Self, Fault> {
        if iv.is_empty() {
            return Err(Fault::type_error(
                "ERR_CRYPTO_INVALID_IV",
                "Invalid initialization vector",
            ));
        }

        let cipher = crate::gcm::Cipher::new(key)
            .map_err(|_| Fault::range_error("ERR_CRYPTO_INVALID_KEYLEN", "Invalid key length"))?;
        let mut hash_key = Zeroizing::new([0u8; BLOCK]);
        cipher.encrypt(&mut hash_key);

        let j0 = if iv.len() == 12 {
            let mut counter = [0u8; BLOCK];
            counter[..12].copy_from_slice(iv);
            counter[15] = 1;
            counter
        } else {
            let mut hash = GHash::new(&(*hash_key).into());
            hash.update_padded(iv);
            let mut length = [0u8; BLOCK];
            length[8..].copy_from_slice(&((iv.len() as u64) * 8).to_be_bytes());
            hash.update_padded(&length);
            let value: [u8; BLOCK] = hash.finalize().into();
            value
        };
        let hash = Some(BlockHash::new(GHash::new(&(*hash_key).into())));

        Ok(Self {
            cipher,
            hash,
            j0,
            counter: j0,
            keystream: [0; BLOCK],
            keystream_pos: BLOCK,
            aad_len: 0,
            data_len: 0,
            aad_finished: false,
            encrypt,
            tag_len,
            auth_tag: None,
            expected_tag: None,
            finalized: false,
        })
    }

    fn next_keystream(&mut self) {
        let counter = u32::from_be_bytes([
            self.counter[12],
            self.counter[13],
            self.counter[14],
            self.counter[15],
        ])
        .wrapping_add(1);
        self.counter[12..].copy_from_slice(&counter.to_be_bytes());
        self.keystream = self.counter;
        self.cipher.encrypt(&mut self.keystream);
        self.keystream_pos = 0;
    }

    fn apply_keystream(&mut self, data: &mut [u8]) {
        let mut offset = 0;

        while offset < data.len() {
            if self.keystream_pos == BLOCK {
                self.next_keystream();
            }

            let available = BLOCK - self.keystream_pos;
            let take = available.min(data.len() - offset);

            for index in 0..take {
                data[offset + index] ^= self.keystream[self.keystream_pos + index];
            }

            self.keystream_pos += take;
            offset += take;
        }
    }

    fn set_aad(&mut self, data: &[u8]) -> bool {
        if self.finalized || self.aad_finished || !self.encrypt && self.data_len > 0 {
            return false;
        }

        let Some(hash) = self.hash.as_mut() else {
            return false;
        };
        hash.update(data);
        self.aad_len = self.aad_len.wrapping_add(data.len() as u64);

        true
    }

    fn update(&mut self, data: &[u8]) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(unsupported_state());
        }

        // Node keeps the AAD phase open for zero-length updates, so setAAD() may follow.
        if data.is_empty() {
            return Ok(Vec::new());
        }

        let data_len = u64::try_from(data.len()).map_err(|_| gcm_data_too_long())?;
        let new_data_len = self
            .data_len
            .checked_add(data_len)
            .ok_or_else(gcm_data_too_long)?;

        if new_data_len > MAX_GCM_DATA {
            return Err(gcm_data_too_long());
        }

        if !self.aad_finished {
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.pad();
            self.aad_finished = true;
        }

        let mut output = data.to_vec();

        if self.encrypt {
            self.apply_keystream(&mut output);
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.update(&output);
        } else {
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.update(&output);
            self.apply_keystream(&mut output);
        }

        self.data_len = new_data_len;

        Ok(output)
    }

    fn tag(&mut self) -> std::result::Result<[u8; BLOCK], Fault> {
        let Some(mut hash) = self.hash.take() else {
            return Err(invalid_state());
        };

        if !self.aad_finished {
            hash.pad();
            self.aad_finished = true;
        }

        hash.pad();
        let mut length = [0u8; BLOCK];
        length[..8].copy_from_slice(&(self.aad_len * 8).to_be_bytes());
        length[8..].copy_from_slice(&(self.data_len * 8).to_be_bytes());
        hash.update_full(&length);
        let mut tag = hash.finalize();
        let mut mask = self.j0;
        self.cipher.encrypt(&mut mask);

        for (byte, key) in tag.iter_mut().zip(mask) {
            *byte ^= key;
        }

        Ok(tag)
    }

    fn finalize(&mut self) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(invalid_state());
        }

        self.finalized = true;
        let tag = self.tag()?;

        if self.encrypt {
            self.auth_tag = Some(tag[..self.tag_len].to_vec());

            return Ok(Vec::new());
        }

        let Some(expected) = self.expected_tag.as_ref() else {
            return Err(auth_failed());
        };

        if expected.len() != self.tag_len || !constant_time_eq(&tag[..self.tag_len], expected) {
            return Err(auth_failed());
        }

        Ok(Vec::new())
    }

    fn set_auth_tag(&mut self, tag: &[u8]) -> std::result::Result<bool, Fault> {
        if self.finalized || !self.encrypt && self.expected_tag.is_some() {
            return Ok(false);
        }

        if self.encrypt {
            return Ok(false);
        }

        if self.tag_len == 0 {
            if !matches!(tag.len(), 4 | 8 | 12 | 13 | 14 | 15 | 16) {
                return Err(Fault::type_error(
                    "ERR_CRYPTO_INVALID_AUTH_TAG",
                    format!("Invalid authentication tag length: {}", tag.len()),
                ));
            }

            self.tag_len = tag.len();
        } else if tag.len() != self.tag_len {
            return Err(Fault::type_error(
                "ERR_CRYPTO_INVALID_AUTH_TAG",
                format!("Invalid authentication tag length: {}", tag.len()),
            ));
        }

        self.expected_tag = Some(tag.to_vec());

        Ok(true)
    }

    fn get_auth_tag(&self) -> std::result::Result<Vec<u8>, Fault> {
        if !self.encrypt || !self.finalized {
            return Err(invalid_state_operation("getAuthTag"));
        }

        self.auth_tag
            .clone()
            .ok_or_else(|| invalid_state_operation("getAuthTag"))
    }
}

struct ChachaState {
    cipher: ChaCha20,
    hash: Option<BlockHash<Poly1305>>,
    aad_len: u64,
    data_len: u64,
    aad_finished: bool,
    encrypt: bool,
    tag_len: usize,
    auth_tag: Option<Vec<u8>>,
    expected_tag: Option<Vec<u8>>,
    finalized: bool,
}

impl ChachaState {
    fn new(
        encrypt: bool,
        key: &[u8],
        iv: &[u8],
        tag_len: usize,
    ) -> std::result::Result<Self, Fault> {
        let mut cipher = ChaCha20::new_from_slices(key, iv)
            .map_err(|_| Fault::range_error("ERR_CRYPTO_INVALID_KEYLEN", "Invalid key length"))?;
        let mut mac_key = Zeroizing::new(poly1305::Key::default());
        cipher
            .try_apply_keystream(&mut mac_key[..])
            .map_err(|_| chacha_data_too_long())?;
        let hash = Some(BlockHash::new(Poly1305::new(&*mac_key)));
        cipher.try_seek(64u64).map_err(|_| chacha_data_too_long())?;

        Ok(Self {
            cipher,
            hash,
            aad_len: 0,
            data_len: 0,
            aad_finished: false,
            encrypt,
            tag_len,
            auth_tag: None,
            expected_tag: None,
            finalized: false,
        })
    }

    fn set_aad(&mut self, data: &[u8]) -> bool {
        if self.finalized || self.aad_finished || (!self.encrypt && self.data_len > 0) {
            return false;
        }

        let Some(hash) = self.hash.as_mut() else {
            return false;
        };
        hash.update(data);
        self.aad_len = self.aad_len.wrapping_add(data.len() as u64);

        true
    }

    fn update(&mut self, data: &[u8]) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(unsupported_state());
        }

        // Node keeps the AAD phase open for zero-length updates, so setAAD() may follow.
        if data.is_empty() {
            return Ok(Vec::new());
        }

        let data_len = u64::try_from(data.len()).map_err(|_| chacha_data_too_long())?;
        let new_data_len = self
            .data_len
            .checked_add(data_len)
            .ok_or_else(chacha_data_too_long)?;

        if new_data_len > MAX_CHACHA_DATA {
            return Err(chacha_data_too_long());
        }

        self.cipher
            .check_remaining(data.len())
            .map_err(|_| chacha_data_too_long())?;

        if !self.aad_finished {
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.pad();
            self.aad_finished = true;
        }

        let mut output = data.to_vec();

        if self.encrypt {
            self.cipher
                .try_apply_keystream(&mut output)
                .map_err(|_| chacha_data_too_long())?;
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.update(&output);
        } else {
            let Some(hash) = self.hash.as_mut() else {
                return Err(unsupported_state());
            };
            hash.update(&output);
            self.cipher
                .try_apply_keystream(&mut output)
                .map_err(|_| chacha_data_too_long())?;
        }

        self.data_len = new_data_len;

        Ok(output)
    }

    fn tag(&mut self) -> std::result::Result<[u8; BLOCK], Fault> {
        let Some(mut hash) = self.hash.take() else {
            return Err(invalid_state());
        };

        if !self.aad_finished {
            hash.pad();
            self.aad_finished = true;
        }

        hash.pad();
        let mut length = [0u8; BLOCK];
        length[..8].copy_from_slice(&self.aad_len.to_le_bytes());
        length[8..].copy_from_slice(&self.data_len.to_le_bytes());
        hash.update_full(&length);
        let tag = hash.finalize();

        Ok(tag)
    }

    fn finalize(&mut self) -> std::result::Result<Vec<u8>, Fault> {
        if self.finalized {
            return Err(invalid_state());
        }

        self.finalized = true;
        let tag = self.tag()?;

        if self.encrypt {
            self.auth_tag = Some(tag[..self.tag_len].to_vec());

            return Ok(Vec::new());
        }

        let Some(expected) = self.expected_tag.as_ref() else {
            return Err(auth_failed());
        };

        if expected.len() != self.tag_len || !constant_time_eq(&tag[..self.tag_len], expected) {
            return Err(auth_failed());
        }

        Ok(Vec::new())
    }

    fn set_auth_tag(&mut self, tag: &[u8]) -> std::result::Result<bool, Fault> {
        if self.finalized || !self.encrypt && self.expected_tag.is_some() {
            return Ok(false);
        }

        if self.encrypt {
            return Ok(false);
        }

        if tag.len() != self.tag_len {
            return Err(Fault::type_error(
                "ERR_CRYPTO_INVALID_AUTH_TAG",
                format!("Invalid authentication tag length: {}", tag.len()),
            ));
        }

        self.expected_tag = Some(tag.to_vec());

        Ok(true)
    }

    fn get_auth_tag(&self) -> std::result::Result<Vec<u8>, Fault> {
        if !self.encrypt || !self.finalized {
            return Err(invalid_state_operation("getAuthTag"));
        }

        self.auth_tag
            .clone()
            .ok_or_else(|| invalid_state_operation("getAuthTag"))
    }
}

enum Engine {
    Block(BlockState),
    Stream(StreamState),
    Gcm(GcmState),
    Chacha(ChachaState),
}

pub struct CipherState {
    engine: Engine,
}

impl CipherState {
    fn create(
        encrypt: bool,
        name: &str,
        key: &[u8],
        iv: Option<&[u8]>,
        auth_tag_length: i32,
    ) -> std::result::Result<Self, Fault> {
        let Some(spec) = spec(name) else {
            return Err(Fault::error("ERR_CRYPTO_UNKNOWN_CIPHER", "Unknown cipher"));
        };

        let invalid_iv =
            || Fault::type_error("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");

        match spec.mode {
            Mode::Ecb => {
                if iv.is_some_and(|iv| !iv.is_empty()) {
                    return Err(invalid_iv());
                }
            }
            Mode::Cbc | Mode::Ctr | Mode::Ofb | Mode::Cfb => {
                if !matches!(iv, Some(iv) if iv.len() == 16) {
                    return Err(invalid_iv());
                }
            }
            Mode::Gcm => {
                if !matches!(iv, Some(iv) if !iv.is_empty()) {
                    return Err(invalid_iv());
                }
            }
            Mode::Chacha20Poly1305 => {
                if !matches!(iv, Some(iv) if iv.len() == 12) {
                    return Err(invalid_iv());
                }
            }
        }

        let tag_len = match spec.mode {
            Mode::Gcm => {
                if auth_tag_length < 0 {
                    if encrypt { 16 } else { 0 }
                } else {
                    let value = auth_tag_length as usize;

                    if !matches!(value, 4 | 8 | 12 | 13 | 14 | 15 | 16) {
                        return Err(Fault::type_error(
                            "ERR_CRYPTO_INVALID_AUTH_TAG",
                            format!("Invalid authentication tag length: {value}"),
                        ));
                    }

                    value
                }
            }
            Mode::Chacha20Poly1305 => {
                let value = if auth_tag_length < 0 {
                    16
                } else {
                    auth_tag_length as usize
                };

                if !(1..=16).contains(&value) {
                    return Err(Fault::type_error(
                        "ERR_CRYPTO_INVALID_AUTH_TAG",
                        format!("Invalid authentication tag length: {value}"),
                    ));
                }

                value
            }
            _ => 0,
        };

        if key.len() != spec.key_len {
            return Err(Fault::range_error(
                "ERR_CRYPTO_INVALID_KEYLEN",
                "Invalid key length",
            ));
        }

        let engine = match spec.mode {
            Mode::Ecb => {
                let cipher = if encrypt {
                    BlockCipher::EcbEncrypt(EcbEncrypt::new(key)?)
                } else {
                    BlockCipher::EcbDecrypt(EcbDecrypt::new(key)?)
                };

                Engine::Block(BlockState {
                    cipher,
                    encrypt,
                    auto_padding: true,
                    pending: Vec::new(),
                    finalized: false,
                })
            }
            Mode::Cbc => {
                let Some(iv) = iv else {
                    return Err(invalid_iv());
                };

                if iv.len() != 16 {
                    return Err(invalid_iv());
                }

                let cipher = if encrypt {
                    BlockCipher::CbcEncrypt(CbcEncrypt::new(key, iv)?)
                } else {
                    BlockCipher::CbcDecrypt(CbcDecrypt::new(key, iv)?)
                };

                Engine::Block(BlockState {
                    cipher,
                    encrypt,
                    auto_padding: true,
                    pending: Vec::new(),
                    finalized: false,
                })
            }
            Mode::Ctr | Mode::Ofb | Mode::Cfb => {
                let Some(iv) = iv else {
                    return Err(invalid_iv());
                };

                if iv.len() != 16 {
                    return Err(invalid_iv());
                }

                let mode = match spec.mode {
                    Mode::Ctr => StreamMode::Ctr(CtrMode::new(key, iv)?),
                    Mode::Ofb => StreamMode::Ofb(OfbMode::new(key, iv)?),
                    Mode::Cfb if encrypt => StreamMode::CfbEncrypt(CfbEncrypt::new(key, iv)?),
                    Mode::Cfb => StreamMode::CfbDecrypt(CfbDecrypt::new(key, iv)?),
                    _ => unreachable!("matched above"),
                };

                Engine::Stream(StreamState {
                    mode,
                    finalized: false,
                })
            }
            Mode::Gcm => {
                let Some(iv) = iv else {
                    return Err(invalid_iv());
                };

                Engine::Gcm(GcmState::new(encrypt, key, iv, tag_len)?)
            }
            Mode::Chacha20Poly1305 => {
                let Some(iv) = iv else {
                    return Err(invalid_iv());
                };

                if iv.len() != 12 {
                    return Err(invalid_iv());
                }

                Engine::Chacha(ChachaState::new(encrypt, key, iv, tag_len)?)
            }
        };

        Ok(Self { engine })
    }

    fn update(&mut self, data: &[u8]) -> std::result::Result<Vec<u8>, Fault> {
        match &mut self.engine {
            Engine::Block(state) => state.update(data),
            Engine::Stream(state) => state.update(data),
            Engine::Gcm(state) => state.update(data),
            Engine::Chacha(state) => state.update(data),
        }
    }

    fn finalize(&mut self) -> std::result::Result<Vec<u8>, Fault> {
        match &mut self.engine {
            Engine::Block(state) => state.finalize(),
            Engine::Stream(state) => state.finalize(),
            Engine::Gcm(state) => state.finalize(),
            Engine::Chacha(state) => state.finalize(),
        }
    }

    fn set_auto_padding(&mut self, auto_padding: bool) -> bool {
        match &mut self.engine {
            Engine::Block(state) => {
                if state.finalized {
                    return false;
                }

                state.auto_padding = auto_padding;

                true
            }
            Engine::Stream(state) => !state.finalized,
            Engine::Gcm(state) => !state.finalized,
            Engine::Chacha(state) => !state.finalized,
        }
    }

    fn set_aad(&mut self, data: &[u8]) -> bool {
        match &mut self.engine {
            Engine::Gcm(state) => state.set_aad(data),
            Engine::Chacha(state) => state.set_aad(data),
            _ => false,
        }
    }

    fn set_auth_tag(&mut self, tag: &[u8]) -> std::result::Result<bool, Fault> {
        match &mut self.engine {
            Engine::Gcm(state) => state.set_auth_tag(tag),
            Engine::Chacha(state) => state.set_auth_tag(tag),
            _ => Ok(false),
        }
    }

    fn get_auth_tag(&self) -> std::result::Result<Vec<u8>, Fault> {
        match &self.engine {
            Engine::Gcm(state) => state.get_auth_tag(),
            Engine::Chacha(state) => state.get_auth_tag(),
            _ => Err(invalid_state_operation("getAuthTag")),
        }
    }
}

#[op]
pub fn cipher_create<'js>(
    ctx: Ctx<'js>,
    encrypt: bool,
    name: String,
    key: Uint8Array<'js>,
    iv: Option<Uint8Array<'js>>,
    auth_tag_length: i32,
) -> Result<NativeObject<'js, CipherState>> {
    let key = crate::ops::secret(&key)?;
    let iv = iv.as_ref().map(copy).transpose()?;
    let state = CipherState::create(encrypt, &name, &key, iv.as_deref(), auth_tag_length)
        .map_err(Fault::into_js)?;

    NativeObject::new(ctx, state)
}

#[op]
pub fn cipher_update<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, CipherState>,
    data: Uint8Array<'js>,
) -> Result<Uint8Array<'js>> {
    let data = copy(&data)?;
    let output = state.borrow_mut()?.update(&data).map_err(Fault::into_js)?;

    bytes(ctx, output)
}

#[op]
pub fn cipher_final<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, CipherState>,
) -> Result<Uint8Array<'js>> {
    let output = state.borrow_mut()?.finalize().map_err(Fault::into_js)?;

    bytes(ctx, output)
}

#[op]
pub fn cipher_set_auto_padding(
    state: NativeObject<'_, CipherState>,
    auto_padding: bool,
) -> Result<bool> {
    Ok(state.borrow_mut()?.set_auto_padding(auto_padding))
}

#[op]
pub fn cipher_set_aad(state: NativeObject<'_, CipherState>, data: Uint8Array<'_>) -> Result<bool> {
    let data = copy(&data)?;

    Ok(state.borrow_mut()?.set_aad(&data))
}

#[op]
pub fn cipher_set_auth_tag(
    state: NativeObject<'_, CipherState>,
    tag: Uint8Array<'_>,
) -> Result<bool> {
    let tag = copy(&tag)?;

    state
        .borrow_mut()?
        .set_auth_tag(&tag)
        .map_err(Fault::into_js)
}

#[op]
pub fn cipher_get_auth_tag<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, CipherState>,
) -> Result<Uint8Array<'js>> {
    let tag = state.borrow()?.get_auth_tag().map_err(Fault::into_js)?;

    bytes(ctx, tag)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_supported_cipher_names() {
        assert!(spec("aes-128-cbc").is_some());
        assert!(spec("AES-256-GCM").is_some());
        assert!(spec("chacha20-poly1305").is_some());
        assert!(spec("aes128").is_some());
        assert!(spec("aes-128-ccm").is_none());
        assert!(spec("bogus").is_none());
    }

    #[test]
    fn gcm_streaming_matches_one_shot() {
        let key = [7u8; 16];
        let iv = [3u8; 12];
        let mut state = CipherState::create(true, "aes-128-gcm", &key, Some(&iv), -1).unwrap();
        assert!(state.set_aad(b"a"));
        assert!(state.set_aad(b"b"));
        let mut out = state.update(b"hello ").unwrap();
        out.extend(state.update(b"world").unwrap());
        out.extend(state.finalize().unwrap());
        let tag = state.get_auth_tag().unwrap();
        let one_shot = crate::gcm::encrypt(&key, &iv, b"ab", b"hello world", 16).unwrap();
        assert_eq!(out, one_shot[..one_shot.len() - 16]);
        assert_eq!(tag, one_shot[one_shot.len() - 16..]);

        let mut dec = CipherState::create(false, "aes-128-gcm", &key, Some(&iv), -1).unwrap();
        assert!(dec.set_aad(b"ab"));
        assert!(dec.set_auth_tag(&tag).unwrap());
        let mut plain = dec.update(&out).unwrap();
        plain.extend(dec.finalize().unwrap());
        assert_eq!(plain, b"hello world");
    }

    #[test]
    fn gcm_streaming_enforces_cumulative_payload_limit_before_keystream() {
        let key = [7u8; 16];
        let iv = [3u8; 12];
        let mut state = GcmState::new(true, &key, &iv, 16).unwrap();

        state.data_len = MAX_GCM_DATA - 16;
        state.counter[12..].copy_from_slice(&(u32::MAX - 1).to_be_bytes());
        state.keystream_pos = BLOCK;

        assert_eq!(state.update(&[0u8; 16]).unwrap().len(), 16);
        assert_eq!(state.data_len, MAX_GCM_DATA);

        let counter = state.counter;
        let keystream_pos = state.keystream_pos;
        let error = state.update(&[0u8; 1]).unwrap_err();

        assert_eq!(error.code, Some("ERR_CRYPTO_OPERATION_FAILED"));
        assert_eq!(state.counter, counter);
        assert_eq!(state.keystream_pos, keystream_pos);
    }

    #[test]
    fn gcm_counter_wraps_modulo_32_bits_within_payload_limit() {
        let key = [7u8; 16];
        let iv = [3u8; 12];
        let mut state = GcmState::new(true, &key, &iv, 16).unwrap();

        state.counter[12..].copy_from_slice(&u32::MAX.to_be_bytes());
        state.keystream_pos = BLOCK;
        let output = state.update(&[0u8; 1]).unwrap();

        assert_eq!(&state.counter[12..], &0u32.to_be_bytes());
        assert_eq!(state.data_len, 1);
        assert_eq!(state.keystream_pos, 1);

        let mut expected = state.counter;
        state.cipher.encrypt(&mut expected);
        assert_eq!(state.keystream, expected);
        assert_eq!(output, vec![expected[0]]);
    }

    #[test]
    fn chacha_keystream_exhaustion_returns_error_without_mutating_state() {
        let key = [7u8; 32];
        let iv = [3u8; 12];
        let mut state = ChachaState::new(true, &key, &iv, 16).unwrap();

        // Start one block before the crate refuses to generate more keystream.
        state
            .cipher
            .seek((u32::MAX as u64 - 1) * CHACHA_BLOCK as u64);
        assert_eq!(
            state.update(&[0u8; CHACHA_BLOCK]).unwrap().len(),
            CHACHA_BLOCK
        );

        let data_len = state.data_len;
        let error = state.update(&[0u8; 1]).unwrap_err();

        assert_eq!(error.code, Some("ERR_CRYPTO_OPERATION_FAILED"));
        assert_eq!(
            error.message,
            "The plaintext is too long for ChaCha20-Poly1305"
        );
        assert_eq!(state.data_len, data_len);

        let mut state = ChachaState::new(false, &key, &iv, 16).unwrap();
        state.data_len = MAX_CHACHA_DATA;
        let before = state.data_len;
        let error = state.update(&[0u8; 1]).unwrap_err();

        assert_eq!(error.code, Some("ERR_CRYPTO_OPERATION_FAILED"));
        assert_eq!(state.data_len, before);
    }

    #[test]
    fn zero_length_updates_keep_aad_phase_open() {
        let key = [7u8; 16];
        let iv = [3u8; 12];
        let mut state = GcmState::new(true, &key, &iv, 16).unwrap();

        assert!(state.update(&[]).unwrap().is_empty());
        assert!(!state.aad_finished);
        assert!(state.set_aad(b"aad"));
        assert!(!state.aad_finished);

        let key = [7u8; 32];
        let mut state = ChachaState::new(true, &key, &iv, 16).unwrap();

        assert!(state.update(&[]).unwrap().is_empty());
        assert!(!state.aad_finished);
        assert!(state.set_aad(b"aad"));
    }

    #[test]
    fn cipher_crates_zeroize_state_on_drop() {
        fn assert_zeroize_on_drop<T: zeroize::ZeroizeOnDrop>() {}

        assert_zeroize_on_drop::<aes::Aes128>();
        assert_zeroize_on_drop::<aes::Aes192>();
        assert_zeroize_on_drop::<aes::Aes256>();
        assert_zeroize_on_drop::<chacha20::ChaChaCore<chacha20::R20, chacha20::variants::Ietf>>();
    }

    #[test]
    fn cbc_padding_round_trips_across_updates() {
        let key = [1u8; 32];
        let iv = [2u8; 16];
        let mut enc = CipherState::create(true, "aes-256-cbc", &key, Some(&iv), -1).unwrap();
        let mut ciphertext = enc.update(b"hello").unwrap();
        ciphertext.extend(enc.finalize().unwrap());
        assert_eq!(ciphertext.len(), 16);

        let mut dec = CipherState::create(false, "aes-256-cbc", &key, Some(&iv), -1).unwrap();
        let mut plain = dec.update(&ciphertext[..5]).unwrap();
        plain.extend(dec.update(&ciphertext[5..]).unwrap());
        plain.extend(dec.finalize().unwrap());
        assert_eq!(plain, b"hello");
    }
}
