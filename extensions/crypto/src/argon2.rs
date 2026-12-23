//! Argon2 key derivation for `node:crypto`.

use argon2::{Algorithm, Argon2, AssociatedData, ParamsBuilder, Version};
use tuki_core::bytes::with_bytes;
use tuki_core::op;
use tuki_core::values::{Ctx, Error, Promise, Result, Uint8Array};
use zeroize::Zeroizing;

use crate::jobs;

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

fn algorithm(name: &str) -> Result<Algorithm> {
    match name {
        "argon2d" => Ok(Algorithm::Argon2d),
        "argon2i" => Ok(Algorithm::Argon2i),
        "argon2id" => Ok(Algorithm::Argon2id),
        _ => Err(Error::type_error("Unsupported Argon2 algorithm")),
    }
}

struct Request {
    algorithm: Algorithm,
    message: Zeroizing<Vec<u8>>,
    nonce: Vec<u8>,
    secret: Zeroizing<Vec<u8>>,
    associated_data: Vec<u8>,
    parallelism: u32,
    tag_length: u32,
    memory: u32,
    passes: u32,
}

impl Request {
    fn derive(&self) -> std::result::Result<Vec<u8>, String> {
        let mut builder = ParamsBuilder::new();

        builder
            .m_cost(self.memory)
            .t_cost(self.passes)
            .p_cost(self.parallelism)
            .output_len(self.tag_length as usize);

        if !self.associated_data.is_empty() {
            let data = AssociatedData::new(&self.associated_data)
                .map_err(|_| "Associated data is too long".to_owned())?;

            builder.data(data);
        }

        let params = builder.build().map_err(|error| error.to_string())?;
        let context = if self.secret.is_empty() {
            Argon2::new(self.algorithm, Version::V0x13, params)
        } else {
            Argon2::new_with_secret(&self.secret, self.algorithm, Version::V0x13, params)
                .map_err(|error| error.to_string())?
        };
        let mut output = Vec::new();

        output
            .try_reserve_exact(self.tag_length as usize)
            .map_err(|_| "Array buffer allocation failed".to_owned())?;
        output.resize(self.tag_length as usize, 0);
        context
            .hash_password_into(&self.message, &self.nonce, &mut output)
            .map_err(|error| error.to_string())?;

        Ok(output)
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "mirrors Node's Argon2 parameters"
)]
fn request(
    name: &str,
    message: &Uint8Array<'_>,
    nonce: &Uint8Array<'_>,
    secret: &Uint8Array<'_>,
    associated_data: &Uint8Array<'_>,
    parallelism: u32,
    tag_length: u32,
    memory: u32,
    passes: u32,
) -> Result<Request> {
    Ok(Request {
        algorithm: algorithm(name)?,
        message: Zeroizing::new(copy(message)?),
        nonce: copy(nonce)?,
        secret: Zeroizing::new(copy(secret)?),
        associated_data: copy(associated_data)?,
        parallelism,
        tag_length,
        memory,
        passes,
    })
}

#[op]
#[allow(
    clippy::too_many_arguments,
    reason = "mirrors Node's Argon2 parameters"
)]
pub fn argon2_sync<'js>(
    ctx: Ctx<'js>,
    name: String,
    message: Uint8Array<'js>,
    nonce: Uint8Array<'js>,
    secret: Uint8Array<'js>,
    associated_data: Uint8Array<'js>,
    parallelism: u32,
    tag_length: u32,
    memory: u32,
    passes: u32,
) -> Result<Uint8Array<'js>> {
    let request = request(
        &name,
        &message,
        &nonce,
        &secret,
        &associated_data,
        parallelism,
        tag_length,
        memory,
        passes,
    )?;
    let output = request.derive().map_err(Error::message)?;

    Uint8Array::new(ctx, &output)
}

#[op]
#[allow(
    clippy::too_many_arguments,
    reason = "mirrors Node's Argon2 parameters"
)]
pub fn argon2_async<'js>(
    ctx: Ctx<'js>,
    name: String,
    message: Uint8Array<'js>,
    nonce: Uint8Array<'js>,
    secret: Uint8Array<'js>,
    associated_data: Uint8Array<'js>,
    parallelism: u32,
    tag_length: u32,
    memory: u32,
    passes: u32,
) -> Result<Promise<'js>> {
    let request = request(
        &name,
        &message,
        &nonce,
        &secret,
        &associated_data,
        parallelism,
        tag_length,
        memory,
        passes,
    )?;

    jobs::blocking(ctx, move || request.derive().map(tuki_core::bytes::Bytes))
}
