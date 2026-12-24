//! Cryptographic primitives, secure randomness, and Web Crypto.
//!
//! The extension has no Node.js dependency. `node:crypto` lives in the `node-crypto`
//! extension, which reuses these operations through a private-access grant.

pub mod argon2;
pub mod asymmetric;
pub mod cipher;
pub mod digest;
pub mod ecdh;
pub mod gcm;
mod jobs;
pub mod kdf;
mod key_ops;
mod ops;
pub mod prime;
pub mod random;
mod shared;
pub mod x509;

use argon2::{argon2_async, argon2_sync};
use cipher::{
    cipher_create, cipher_final, cipher_get_auth_tag, cipher_set_aad, cipher_set_auth_tag,
    cipher_set_auto_padding, cipher_update,
};
use ecdh::{
    ecdh_compute_secret, ecdh_convert_key, ecdh_create, ecdh_generate_keys, ecdh_get_private_key,
    ecdh_get_public_key, ecdh_set_private_key, ecdh_set_public_key,
};
use key_ops::{
    asymmetric_decrypt, asymmetric_diffie_hellman, asymmetric_encrypt, asymmetric_generate,
    asymmetric_generate_async, asymmetric_key_curve, asymmetric_key_equals,
    asymmetric_key_export_der, asymmetric_key_export_jwk, asymmetric_key_export_pem,
    asymmetric_key_from_der, asymmetric_key_from_jwk, asymmetric_key_from_pem,
    asymmetric_key_is_private, asymmetric_key_modulus_length, asymmetric_key_public,
    asymmetric_key_public_exponent, asymmetric_key_type, asymmetric_private_encrypt,
    asymmetric_public_decrypt, asymmetric_sign, asymmetric_verify,
};
use ops::{
    aes_gcm_decrypt, aes_gcm_encrypt, create_hash, create_hmac, digest_async, digest_copy,
    digest_final, digest_length, digest_update, hmac_sign, hmac_verify, key_byte_length,
    key_derive_hkdf, key_derive_hkdf_sync, key_derive_pbkdf2, key_export_jwk, key_export_raw,
    key_from_bytes, key_from_jwk, key_generate, pbkdf2_async, pbkdf2_sync, prime_check_async,
    prime_check_sync, prime_generate_async, prime_generate_sync, random_bytes, random_bytes_async,
    random_fill, random_int, random_uuid, scrypt_async, scrypt_check, scrypt_sync,
    timing_safe_equal,
};
use shared::key_register_shared;
use tuki_core::values::{self, Ctx};
use tuki_core::{extension, state};
use x509::{
    x509_asn1_curve, x509_bits, x509_ca, x509_check_ip, x509_check_issued, x509_exponent,
    x509_fingerprint, x509_info_access, x509_issuer, x509_issuer_entries, x509_key_usage,
    x509_legacy_pubkey, x509_modulus, x509_nist_curve, x509_parse, x509_pem, x509_pss_hash,
    x509_pss_mgf_hash, x509_pss_salt_length, x509_public_key_kind, x509_raw, x509_san_dns,
    x509_san_emails, x509_serial_number, x509_signature, x509_signature_algorithm,
    x509_signature_algorithm_oid, x509_spki, x509_subject, x509_subject_alt_name, x509_subject_cns,
    x509_subject_emails, x509_subject_entries, x509_tbs, x509_valid_from, x509_valid_from_ms,
    x509_valid_to, x509_valid_to_ms,
};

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
        key_derive_hkdf_sync,
        key_from_bytes,
        key_from_jwk,
        key_generate,
        key_register_shared,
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
        asymmetric_key_from_pem,
        asymmetric_key_from_der,
        asymmetric_key_from_jwk,
        asymmetric_key_public,
        asymmetric_key_is_private,
        asymmetric_key_type,
        asymmetric_key_curve,
        asymmetric_key_modulus_length,
        asymmetric_key_public_exponent,
        asymmetric_key_export_der,
        asymmetric_key_export_pem,
        asymmetric_key_export_jwk,
        asymmetric_key_equals,
        asymmetric_sign,
        asymmetric_verify,
        asymmetric_encrypt,
        asymmetric_decrypt,
        asymmetric_generate,
        asymmetric_generate_async,
        cipher_create,
        cipher_update,
        cipher_final,
        cipher_set_auto_padding,
        cipher_set_aad,
        cipher_set_auth_tag,
        cipher_get_auth_tag,
        asymmetric_private_encrypt,
        asymmetric_public_decrypt,
        asymmetric_diffie_hellman,
        ecdh_create,
        ecdh_generate_keys,
        ecdh_get_public_key,
        ecdh_get_private_key,
        ecdh_set_private_key,
        ecdh_set_public_key,
        ecdh_compute_secret,
        ecdh_convert_key,
        x509_parse,
        x509_subject,
        x509_issuer,
        x509_subject_entries,
        x509_issuer_entries,
        x509_subject_alt_name,
        x509_valid_from,
        x509_valid_to,
        x509_valid_from_ms,
        x509_valid_to_ms,
        x509_serial_number,
        x509_signature_algorithm,
        x509_signature_algorithm_oid,
        x509_key_usage,
        x509_info_access,
        x509_ca,
        x509_raw,
        x509_spki,
        x509_tbs,
        x509_signature,
        x509_pem,
        x509_subject_cns,
        x509_san_dns,
        x509_san_emails,
        x509_subject_emails,
        x509_fingerprint,
        x509_check_ip,
        x509_check_issued,
        x509_public_key_kind,
        x509_modulus,
        x509_exponent,
        x509_legacy_pubkey,
        x509_bits,
        x509_asn1_curve,
        x509_nist_curve,
        x509_pss_hash,
        x509_pss_mgf_hash,
        x509_pss_salt_length,
        argon2_sync,
        argon2_async,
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
