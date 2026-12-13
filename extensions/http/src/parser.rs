//! HTTP/1 head parsing for socket-preserving Node adapters.
use tuki_core::{
    bytes::Bytes,
    op,
    values::{Ctx, Error, IntoJs, Result, Value},
};

#[op]
pub fn parse_head<'js>(ctx: Ctx<'js>, bytes: Bytes, response: bool) -> Result<Value<'js>> {
    let mut headers = [httparse::EMPTY_HEADER; 128];
    let (offset, version, first, second, headers) = if response {
        let mut head = httparse::Response::new(&mut headers);
        let offset = match head
            .parse(&bytes.0)
            .map_err(|e| Error::message(e.to_string()))?
        {
            httparse::Status::Partial => return Ok(ctx.undefined()),
            httparse::Status::Complete(offset) => offset,
        };
        (
            offset,
            head.version.unwrap_or(1),
            head.code.unwrap_or(0).to_string(),
            head.reason.unwrap_or("").to_owned(),
            head.headers,
        )
    } else {
        let mut head = httparse::Request::new(&mut headers);
        let offset = match head
            .parse(&bytes.0)
            .map_err(|e| Error::message(e.to_string()))?
        {
            httparse::Status::Partial => return Ok(ctx.undefined()),
            httparse::Status::Complete(offset) => offset,
        };
        (
            offset,
            head.version.unwrap_or(1),
            head.method.unwrap_or("").to_owned(),
            head.path.unwrap_or("").to_owned(),
            head.headers,
        )
    };
    let mut pairs = Vec::with_capacity(headers.len() * 2);
    for header in headers {
        pairs.push(header.name.to_owned());
        pairs.push(header.value.iter().map(|b| char::from(*b)).collect());
    }
    vec![
        (offset as u32).into_js(ctx)?,
        (version as u32).into_js(ctx)?,
        first.into_js(ctx)?,
        second.into_js(ctx)?,
        pairs.into_js(ctx)?,
    ]
    .into_js(ctx)
}

#[op]
pub fn status_codes() -> Vec<String> {
    (100..=599)
        .filter_map(|code| {
            let status = http::StatusCode::from_u16(code).ok()?;
            Some(vec![
                code.to_string(),
                status.canonical_reason()?.to_owned(),
            ])
        })
        .flatten()
        .collect()
}
