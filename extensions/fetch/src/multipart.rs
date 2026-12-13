//! The `multipart/form-data` parser that `Body.formData()` uses.
//!
//! It follows the parser from the multipart/form-data specification draft that the Fetch
//! Standard points to: https://andreubotella.github.io/multipart-form-data/

use std::ops::Range;

/// One entry of a parsed body. `body` indexes the input.
#[derive(Debug, PartialEq)]
pub struct Part {
    pub name: String,
    pub filename: Option<String>,
    pub content_type: Option<String>,
    pub body: Range<usize>,
}

/// Parse `input` with `boundary`. `None` means the body is not valid multipart/form-data.
/// https://andreubotella.github.io/multipart-form-data/#parse-a-multipart-form-data-body
pub fn parse(input: &[u8], boundary: &[u8]) -> Option<Vec<Part>> {
    let mut delimiter = Vec::with_capacity(boundary.len() + 4);

    delimiter.extend_from_slice(b"\r\n--");
    delimiter.extend_from_slice(boundary);

    let dash_boundary = &delimiter[2..];
    let mut parts = Vec::new();
    let mut position = 0;

    loop {
        if !input[position..].starts_with(dash_boundary) {
            return None;
        }

        position += dash_boundary.len();

        if input[position..].starts_with(b"--") {
            return Some(parts);
        }

        if !input[position..].starts_with(b"\r\n") {
            return None;
        }

        position += 2;

        let headers = parse_headers(input, &mut position)?;
        let length = find(&input[position..], &delimiter)?;
        let body = position..position + length;

        // The next delimiter starts after the CRLF that ends the body.
        position += length + 2;
        parts.push(Part {
            name: headers.name,
            filename: headers.filename,
            content_type: headers.content_type,
            body,
        });
    }
}

struct Headers {
    name: String,
    filename: Option<String>,
    content_type: Option<String>,
}

/// https://andreubotella.github.io/multipart-form-data/#parse-multipart-form-data-headers
fn parse_headers(input: &[u8], position: &mut usize) -> Option<Headers> {
    let mut name = None;
    let mut filename = None;
    let mut content_type = None;

    loop {
        if input[*position..].starts_with(b"\r\n") {
            *position += 2;

            return Some(Headers {
                name: name?,
                filename,
                content_type,
            });
        }

        let header_name_length = input[*position..]
            .iter()
            .position(|&byte| matches!(byte, b':' | b'\r' | b'\n'))?;
        let header_name = &input[*position..*position + header_name_length];

        if header_name.is_empty() || !header_name.iter().all(|&byte| is_token(byte)) {
            return None;
        }

        *position += header_name_length;

        if input.get(*position) != Some(&b':') {
            return None;
        }

        *position += 1;
        skip_whitespace(input, position);

        if header_name.eq_ignore_ascii_case(b"content-disposition") {
            let prefix = b"form-data; name=\"";

            if !input[*position..].starts_with(prefix) {
                return None;
            }

            *position += prefix.len();
            name = Some(parse_quoted(input, position)?);
            filename = None;

            let filename_prefix = b"; filename=\"";

            if input[*position..].starts_with(filename_prefix) {
                *position += filename_prefix.len();
                filename = Some(parse_quoted(input, position)?);
            }
        } else if header_name.eq_ignore_ascii_case(b"content-type") {
            let length = line_length(&input[*position..]);
            let value = trim_trailing_whitespace(&input[*position..*position + length]);

            // Isomorphic decode: each byte becomes the code point with the same value.
            content_type = Some(value.iter().map(|&byte| byte as char).collect());
            *position += length;
        } else {
            *position += line_length(&input[*position..]);
        }

        if !input[*position..].starts_with(b"\r\n") {
            return None;
        }

        *position += 2;
    }
}

/// A name or filename up to the closing quote. Encoders escape quotes and line breaks as
/// `%22`, `%0D`, and `%0A`, so only those sequences are decoded.
/// https://andreubotella.github.io/multipart-form-data/#parse-a-multipart-form-data-name
fn parse_quoted(input: &[u8], position: &mut usize) -> Option<String> {
    let length = input[*position..]
        .iter()
        .position(|&byte| matches!(byte, b'"' | b'\r' | b'\n'))?;
    let raw = &input[*position..*position + length];

    if input[*position + length] != b'"' {
        return None;
    }

    *position += length + 1;

    let mut decoded = Vec::with_capacity(raw.len());
    let mut index = 0;

    while index < raw.len() {
        let escape = match raw.get(index..index + 3) {
            Some(b"%0A") | Some(b"%0a") => Some(b'\n'),
            Some(b"%0D") | Some(b"%0d") => Some(b'\r'),
            Some(b"%22") => Some(b'"'),
            _ => None,
        };

        if let Some(byte) = escape {
            decoded.push(byte);
            index += 3;
        } else {
            decoded.push(raw[index]);
            index += 1;
        }
    }

    Some(String::from_utf8_lossy(&decoded).into_owned())
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn line_length(input: &[u8]) -> usize {
    input
        .iter()
        .position(|&byte| matches!(byte, b'\r' | b'\n'))
        .unwrap_or(input.len())
}

fn skip_whitespace(input: &[u8], position: &mut usize) {
    while matches!(input.get(*position), Some(b' ' | b'\t')) {
        *position += 1;
    }
}

fn trim_trailing_whitespace(mut value: &[u8]) -> &[u8] {
    while let [rest @ .., b' ' | b'\t'] = value {
        value = rest;
    }

    value
}

/// https://fetch.spec.whatwg.org/#token
fn is_token(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text<'a>(input: &'a [u8], part: &Part) -> &'a [u8] {
        &input[part.body.clone()]
    }

    #[test]
    fn parses_fields_and_files() {
        let input = b"--b\r\n\
            Content-Disposition: form-data; name=\"field\"\r\n\r\n\
            value\r\n\
            --b\r\n\
            Content-Disposition: form-data; name=\"a%22b%0Ac\"; filename=\"f.txt\"\r\n\
            Content-Type: text/plain \r\n\r\n\
            line\r\nline\r\n\
            --b--\r\n";
        let parts = parse(input, b"b").unwrap();

        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].name, "field");
        assert_eq!(parts[0].filename, None);
        assert_eq!(text(input, &parts[0]), b"value");
        assert_eq!(parts[1].name, "a\"b\nc");
        assert_eq!(parts[1].filename.as_deref(), Some("f.txt"));
        assert_eq!(parts[1].content_type.as_deref(), Some("text/plain"));
        assert_eq!(text(input, &parts[1]), b"line\r\nline");
    }

    #[test]
    fn accepts_an_empty_body_list() {
        assert_eq!(parse(b"--b--", b"b"), Some(Vec::new()));
    }

    #[test]
    fn rejects_malformed_bodies() {
        assert_eq!(parse(b"", b"b"), None);
        assert_eq!(parse(b"--b\r\n\r\nvalue\r\n--b--", b"b"), None);
        assert_eq!(
            parse(
                b"--b\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\nvalue",
                b"b"
            ),
            None,
        );
        assert_eq!(
            parse(
                b"--b\r\nContent-Disposition: attachment\r\n\r\nv\r\n--b--",
                b"b"
            ),
            None,
        );
        assert_eq!(parse(b"--b\r\nBad Header: x\r\n\r\nv\r\n--b--", b"b"), None,);
    }
}
