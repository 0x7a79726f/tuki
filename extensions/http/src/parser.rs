//! HTTP/1 head parsing for socket-preserving Node adapters.
use tuki_core::{
    bytes::{Bytes, with_bytes},
    op,
    values::{Ctx, Error, IntoJs, Result, Uint8Array, Value},
};

struct ParsedHead {
    offset: usize,
    version: u8,
    first: String,
    second: String,
    pairs: Vec<String>,
}

fn parse(bytes: &[u8], response: bool) -> Result<Option<ParsedHead>> {
    let mut headers = [httparse::EMPTY_HEADER; 128];
    let (offset, version, first, second, headers) = if response {
        let mut head = httparse::Response::new(&mut headers);
        let offset = match head
            .parse(bytes)
            .map_err(|e| Error::message(e.to_string()))?
        {
            httparse::Status::Partial => return Ok(None),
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
            .parse(bytes)
            .map_err(|e| Error::message(e.to_string()))?
        {
            httparse::Status::Partial => return Ok(None),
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
    Ok(Some(ParsedHead {
        offset,
        version,
        first,
        second,
        pairs,
    }))
}

#[op]
pub fn parse_head<'js>(
    ctx: Ctx<'js>,
    bytes: Uint8Array<'js>,
    response: bool,
) -> Result<Value<'js>> {
    // SAFETY: the private parser reads socket-owned, non-shared input. Parsing
    // calls no JS and copies all retained metadata before releasing the borrow.
    let parsed = unsafe { with_bytes(&bytes, |bytes| parse(bytes, response)) }??;
    let Some(head) = parsed else {
        return Ok(ctx.undefined());
    };
    vec![
        (head.offset as u32).into_js(ctx)?,
        (head.version as u32).into_js(ctx)?,
        head.first.into_js(ctx)?,
        head.second.into_js(ctx)?,
        head.pairs.into_js(ctx)?,
    ]
    .into_js(ctx)
}

#[op]
pub fn serialize_head(line: String, pairs: Vec<String>) -> Result<Bytes> {
    serialize(&line, &pairs)
}

fn serialize(line: &str, pairs: &[String]) -> Result<Bytes> {
    if !pairs.len().is_multiple_of(2) {
        return Err(Error::type_error("Invalid header pairs"));
    }
    let mut bytes = Vec::new();
    append_header_text(&mut bytes, line)?;
    bytes.extend_from_slice(b"\r\n");
    for pair in pairs.as_chunks::<2>().0 {
        http::HeaderName::from_bytes(pair[0].as_bytes()).map_err(|_| {
            Error::message(format!("Invalid HTTP header name: {}", pair[0]))
                .with_code("ERR_INVALID_HTTP_TOKEN")
        })?;
        bytes.extend_from_slice(pair[0].as_bytes());
        bytes.extend_from_slice(b": ");
        append_header_text(&mut bytes, &pair[1])?;
        bytes.extend_from_slice(b"\r\n");
    }
    bytes.extend_from_slice(b"\r\n");
    Ok(Bytes(bytes))
}

fn append_header_text(bytes: &mut Vec<u8>, text: &str) -> Result<()> {
    for character in text.chars() {
        let code = character as u32;
        if code != 9 && !(32..=126).contains(&code) && !(128..=255).contains(&code) {
            return Err(
                Error::message("Invalid character in HTTP head").with_code("ERR_INVALID_CHAR")
            );
        }
        bytes.push(code as u8);
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialized_heads_preserve_latin1_and_reject_injection() {
        let pairs = vec!["X-Test".to_owned(), "value\u{00e9}\t".to_owned()];

        let output = serialize("HTTP/1.1 200 OK", &pairs).unwrap();

        assert_eq!(output.0, b"HTTP/1.1 200 OK\r\nX-Test: value\xe9\t\r\n\r\n");
        assert!(serialize("HTTP/1.1 200 OK", &["invalid name".into(), "value".into()]).is_err());
        assert!(serialize("HTTP/1.1 200 OK", &["X-Test".into()]).is_err());
        for invalid in ["line\r\nbreak", "nul\0", "\u{007f}", "\u{0100}"] {
            assert!(serialize("HTTP/1.1 200 OK", &["X-Test".into(), invalid.into()]).is_err());
        }
    }

    #[test]
    fn parsing_copies_only_complete_head_metadata() {
        assert!(parse(b"GET / HTTP/1.1\r\nHost:", false).unwrap().is_none());
        let input = b"GET /path HTTP/1.1\r\nHost: example.test\r\nX-Test: \xe9\r\n\r\nbody";

        let parsed = parse(input, false).unwrap().unwrap();

        assert_eq!(parsed.offset, input.len() - 4);
        assert_eq!(parsed.first, "GET");
        assert_eq!(parsed.second, "/path");
        assert_eq!(parsed.pairs, ["Host", "example.test", "X-Test", "\u{00e9}"]);
    }
}
