//! Immutable blob contents.

use std::sync::Arc;

use tuki_streams::native::{Bytes, ChunksSource};

/// The bytes of a `Blob` or `File`. They never change after construction, so blobs, slices,
/// streams, and object URL entries share them without copying.
#[derive(Debug, Default)]
pub struct BlobData {
    parts: Vec<Bytes>,
    size: u64,
}

/// The handle that JavaScript `Blob` objects hold.
pub type BlobHandle = Arc<BlobData>;

impl BlobData {
    pub fn new(parts: Vec<Bytes>) -> Self {
        let parts: Vec<Bytes> = parts.into_iter().filter(|part| !part.is_empty()).collect();
        let size = parts.iter().map(|part| part.len() as u64).sum();

        Self { parts, size }
    }

    pub fn size(&self) -> u64 {
        self.size
    }

    /// The contents as shared chunks, in order.
    pub fn parts(&self) -> &[Bytes] {
        &self.parts
    }

    /// A source that streams the contents without copying them.
    pub fn source(&self) -> ChunksSource {
        ChunksSource::new(self.parts.iter().cloned())
    }

    /// The bytes from `start` to `end`. Both are clamped to the size. Parts are shared, not
    /// copied.
    pub fn slice(&self, start: u64, end: u64) -> Self {
        let end = end.min(self.size);
        let start = start.min(end);
        let mut parts = Vec::new();
        let mut offset = 0u64;

        for part in &self.parts {
            let part_start = offset;
            let part_end = offset + part.len() as u64;

            offset = part_end;

            if part_end <= start {
                continue;
            }

            if part_start >= end {
                break;
            }

            let from = start.saturating_sub(part_start) as usize;
            let to = (end.min(part_end) - part_start) as usize;

            parts.push(part.slice(from..to));
        }

        Self {
            parts,
            size: end - start,
        }
    }

    /// Copy the contents into one contiguous buffer.
    pub fn to_vec(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(self.size as usize);

        for part in &self.parts {
            bytes.extend_from_slice(part);
        }

        bytes
    }

    /// UTF-8 decode, as the Encoding Standard does: a leading byte order mark is removed and
    /// invalid sequences become U+FFFD.
    pub fn text(&self) -> String {
        let bytes = match self.parts.as_slice() {
            [] => return String::new(),
            [part] => std::borrow::Cow::Borrowed(part.as_ref()),
            _ => std::borrow::Cow::Owned(self.to_vec()),
        };
        let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);

        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Convert line endings to the platform's native line ending, for `endings: "native"`.
/// https://w3c.github.io/FileAPI/#convert-line-endings-to-native
pub fn native_line_endings(text: &str) -> String {
    let native = if cfg!(windows) { "\r\n" } else { "\n" };
    let mut output = String::with_capacity(text.len());
    let mut characters = text.chars().peekable();

    while let Some(character) = characters.next() {
        match character {
            '\r' => {
                if characters.peek() == Some(&'\n') {
                    characters.next();
                }

                output.push_str(native);
            }
            '\n' => output.push_str(native),
            other => output.push(other),
        }
    }

    output
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(parts: &[&'static [u8]]) -> BlobData {
        BlobData::new(parts.iter().map(|part| Bytes::from_static(part)).collect())
    }

    #[test]
    fn slices_share_parts_across_boundaries() {
        let blob = data(&[b"abc", b"", b"def", b"gh"]);
        let slice = blob.slice(2, 7);

        assert_eq!(slice.size(), 5);
        assert_eq!(slice.to_vec(), b"cdefg");
        assert_eq!(slice.parts().len(), 3);
        assert_eq!(blob.slice(5, 100).to_vec(), b"fgh");
        assert_eq!(blob.slice(6, 2).size(), 0);
    }

    #[test]
    fn text_removes_one_byte_order_mark_and_replaces_invalid_bytes() {
        assert_eq!(data(&[b"\xef\xbb", b"\xbfa\xff"]).text(), "a\u{fffd}");
        assert_eq!(data(&[b"\xef\xbb\xbf\xef\xbb\xbf"]).text(), "\u{feff}");
    }

    #[test]
    fn native_line_endings_replace_every_form() {
        let native = if cfg!(windows) { "\r\n" } else { "\n" };

        assert_eq!(
            native_line_endings("a\rb\r\nc\nd\r"),
            format!("a{native}b{native}c{native}d{native}")
        );
    }
}
