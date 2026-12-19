//! Fetch Standard interfaces and standalone HTTP(S) client.
//!
//! The interfaces are JavaScript. Rust parses `multipart/form-data` bodies so that file
//! entries share the body bytes instead of copying them.

mod http;
mod multipart;
pub mod websocket;

use websocket::{
    websocket_abort, websocket_buffered, websocket_close, websocket_connect, websocket_control,
    websocket_pause, websocket_send,
};

use http::{fetch_abort, fetch_abort_handle, fetch_send};

use tuki_blob::{BlobData, BlobHandle, create_handle};
use tuki_core::{
    bytes::with_bytes,
    extension, op,
    values::{Ctx, Error, FromJs, IntoJs, NativeObject, Object, Result, Uint8Array, Value},
};
use tuki_streams::native::Bytes;

#[op]
fn fetch_mark_uncloneable(object: Object<'_>) -> Result<()> {
    tuki_core::structured_data::mark_uncloneable(object)
}

/// A boundary for an encoded `FormData` body. Random bytes make it unlikely that an entry
/// contains it.
#[op]
fn multipart_boundary() -> Result<String> {
    let mut random = [0u8; 12];

    getrandom::fill(&mut random)
        .map_err(|error| Error::message(format!("Random number generation failed: {error}")))?;

    let mut boundary = String::from("----formdata-tuki-");

    for byte in random {
        boundary.push_str(&format!("{byte:02x}"));
    }

    Ok(boundary)
}

/// Parse a multipart/form-data body, given as a `Uint8Array` or a blob handle. The result
/// lists four values per entry: the name, the filename or null, the content type or null,
/// and the value, which is a string for fields and a blob handle for files. Returns null
/// when the body cannot be parsed.
#[op]
fn multipart_parse<'js>(
    ctx: Ctx<'js>,
    body: Value<'js>,
    boundary: String,
) -> Result<Option<Vec<Value<'js>>>> {
    let bytes = if let Ok(blob) = NativeObject::<BlobHandle>::from_js(ctx, body.clone()) {
        let data = tuki_blob::blob_data(&blob)?;

        match data.parts() {
            [] => Bytes::new(),
            [part] => part.clone(),
            _ => Bytes::from(data.to_vec()),
        }
    } else {
        let view = Uint8Array::from_js(ctx, body)?;

        // SAFETY: Body bytes come from buffers that Tuki created while reading the body, and
        // only this copy runs while they are borrowed.
        unsafe { with_bytes(&view, Bytes::copy_from_slice)? }
    };

    let Some(parts) = multipart::parse(&bytes, boundary.as_bytes()) else {
        return Ok(None);
    };
    let mut entries = Vec::with_capacity(parts.len() * 4);

    for part in parts {
        let body = &bytes[part.body.clone()];

        entries.push(ctx.string(&part.name));

        if let Some(filename) = part.filename {
            let content_type = part.content_type.unwrap_or_else(|| "text/plain".into());
            let file = create_handle(ctx, BlobData::new(vec![bytes.slice(part.body)]))?;

            entries.push(ctx.string(&filename));
            entries.push(ctx.string(&content_type));
            entries.push(file.into_js(ctx)?);
        } else {
            entries.push(ctx.null());
            entries.push(ctx.null());
            entries.push(ctx.string(&String::from_utf8_lossy(body)));
        }
    }

    Ok(Some(entries))
}

extension! {
    name = "fetch",
    grants = ["http"],
    dependencies = ["webidl", "events", "encoding", "url", "streams", "blob", "tls"],
    state = http::initialize,
    ops = [fetch_mark_uncloneable, multipart_boundary, multipart_parse, fetch_abort_handle, fetch_abort, fetch_send, websocket_connect, websocket_control, websocket_pause, websocket_send, websocket_close, websocket_abort, websocket_buffered],
    modules = {
        tuki {
            Private "fetch/headers" => ts("headers.ts"),
            Private "fetch/mime" => ts("mime.ts"),
            Private "fetch/body" => ts("body.ts"),
            Private "fetch/interfaces" => ts("interfaces.ts"),
            Private "fetch/bootstrap" => ts("bootstrap.ts"),
            Private "fetch/http" => ts("http.ts"),
            Private "fetch/event_source" => ts("event_source.ts"),
            Private "fetch/websocket" => ts("websocket.ts"),
            Private "fetch/data-url" => ts("data-url.ts"),
        }
    },
    bootstrap = ["tuki:fetch/bootstrap"],
}
