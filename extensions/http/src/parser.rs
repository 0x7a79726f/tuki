//! HTTP/1 head parsing for socket-preserving Node adapters.
use tuki_core::{
    bytes::{with_bytes, with_bytes_mut},
    op,
    values::{Array, Ctx, Error, JsString, Result, Uint8Array, Value, Values},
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
    let result = Values::with_capacity(ctx, 5);

    result.append(head.offset as u32)?;
    result.append(u32::from(head.version))?;
    result.append(head.first)?;
    result.append(head.second)?;
    result.append(head.pairs)?;

    Ok(Array::from_values(ctx, &result)?.as_value())
}

/// Writes a head that JavaScript built from validated Latin-1 text to the start of `target`,
/// one byte for each code unit. A body may follow in the rest of the buffer. Characters that
/// can never appear in a head are still rejected here, so a validation mistake cannot put
/// other bytes on the wire.
#[op]
pub fn encode_head(target: Uint8Array<'_>, head: JsString<'_>) -> Result<()> {
    head.with_utf8(|text| {
        // SAFETY: `target` is a new Buffer that no JavaScript runs against during this call,
        // and encoding runs Rust only, without allocating on the engine heap.
        unsafe { with_bytes_mut(&target, |bytes| encode_latin1(text, bytes)) }?
    })
}

fn encode_latin1(text: &str, target: &mut [u8]) -> Result<()> {
    for (index, character) in text.chars().enumerate() {
        let code = character as u32;

        if code != 9
            && code != 10
            && code != 13
            && !(32..=126).contains(&code)
            && !(128..=255).contains(&code)
        {
            return Err(
                Error::message("Invalid character in HTTP head").with_code("ERR_INVALID_CHAR")
            );
        }

        let Some(byte) = target.get_mut(index) else {
            return Err(Error::range_error("HTTP head does not fit its buffer"));
        };

        *byte = code as u8;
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
    fn encoded_heads_preserve_latin1_and_reject_other_characters() {
        let head = "HTTP/1.1 200 OK\r\nX-Test: value\u{00e9}\t\r\n\r\n";
        let mut output = vec![0; head.chars().count()];

        encode_latin1(head, &mut output).unwrap();

        assert_eq!(output, b"HTTP/1.1 200 OK\r\nX-Test: value\xe9\t\r\n\r\n");
        for invalid in ["nul\0", "\u{007f}", "\u{0100}"] {
            let mut output = vec![0; invalid.chars().count()];

            assert!(encode_latin1(invalid, &mut output).is_err());
        }
        assert!(encode_latin1("long", &mut [0; 3]).is_err());

        let mut output = *b"headbody";

        encode_latin1("HEAD", &mut output).unwrap();

        assert_eq!(&output, b"HEADbody");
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
