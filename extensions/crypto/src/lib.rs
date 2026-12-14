//! Cryptographic primitives, secure randomness, and Web Crypto.
//!
//! The extension has no Node.js dependency. `node:crypto` lives in the `node-crypto`
//! extension, which reuses these operations through a private-access grant.

pub mod digest;
pub mod gcm;
mod jobs;
pub mod kdf;
mod ops;
pub mod prime;
pub mod random;

use ops::{
    aes_gcm_decrypt, aes_gcm_encrypt, create_hash, create_hmac, digest_async, digest_copy,
    digest_final, digest_length, digest_update, hmac_sign, hmac_verify, key_byte_length,
    key_derive_hkdf, key_derive_pbkdf2, key_export_jwk, key_export_raw, key_from_bytes,
    key_from_jwk, key_generate, pbkdf2_async, pbkdf2_sync, prime_check_async, prime_check_sync,
    prime_generate_async, prime_generate_sync, random_bytes, random_bytes_async, random_fill,
    random_int, random_uuid, scrypt_async, scrypt_check, scrypt_sync, timing_safe_equal,
};
use tuki_core::values::{self, Ctx};
use tuki_core::{extension, state};

fn initialize(ctx: Ctx<'_>) -> values::Result<()> {
    state::with_state(ctx, |state| {
        state.insert(jobs::CryptoState::new())?;

        Ok(())
    })
}

extension! {
    name = "crypto",
    state = initialize,
    dependencies = ["webidl"],
    grants = ["node-crypto"],
    ops = [
        random_fill,
        random_bytes,
        random_bytes_async,
        random_int,
        random_uuid,
        digest_length,
        create_hash,
        create_hmac,
        digest_update,
        digest_final,
        digest_copy,
        timing_safe_equal,
        pbkdf2_sync,
        pbkdf2_async,
        scrypt_check,
        scrypt_sync,
        scrypt_async,
        digest_async,
        key_derive_pbkdf2,
        key_derive_hkdf,
        key_from_bytes,
        key_from_jwk,
        key_generate,
        key_byte_length,
        key_export_raw,
        key_export_jwk,
        hmac_sign,
        hmac_verify,
        aes_gcm_encrypt,
        aes_gcm_decrypt,
        prime_generate_sync,
        prime_generate_async,
        prime_check_sync,
        prime_check_async,
    ],
    modules = {
        tuki {
            Private "crypto/interfaces" => ts("interfaces.ts"),
            Private "crypto/algorithms" => ts("algorithms.ts"),
            Private "crypto/random" => ts("random.ts"),
            Private "crypto/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:crypto/bootstrap"],
}
