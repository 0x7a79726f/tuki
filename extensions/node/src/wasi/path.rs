//! uvwasi's path resolver (src/path_resolver.c): guest paths are joined to the path of a
//! descriptor, normalized, checked to stay inside it, and then mapped to host paths.
//!
//! Some checks deliberately read lengths the way uvwasi does, so that paths resolve to
//! the same results as in Node.

use super::{
    abi::{EINVAL, ELOOP, ENOTCAPABLE, Errno, LOOKUP_SYMLINK_FOLLOW},
    host,
    table::Entry,
};

const MAX_SYMLINK_FOLLOWS: u32 = 32;

fn is_slash(byte: u8) -> bool {
    byte == b'/' || (cfg!(windows) && byte == b'\\')
}

fn is_absolute(path: &[u8]) -> bool {
    path.first() == Some(&b'/')
}

/// The byte at `index`, or NUL past the end, as C code reading a string sees it.
fn byte_at(path: &[u8], index: usize) -> u8 {
    path.get(index).copied().unwrap_or(0)
}

fn combine(first: &[u8], second: &[u8]) -> Vec<u8> {
    let mut combined = Vec::with_capacity(first.len() + second.len() + 1);
    combined.extend_from_slice(first);
    combined.push(b'/');
    combined.extend_from_slice(second);
    combined
}

/// uvwasi__normalize_path(): remove `.` segments and repeated slashes, and resolve `..`
/// against earlier segments, keeping leading `..` segments of relative paths.
pub fn normalize(path: &[u8]) -> Vec<u8> {
    let has_trailing_slash = path.last().is_some_and(|byte| is_slash(*byte));
    let absolute = is_absolute(path);
    let mut normalized: Vec<u8> = Vec::with_capacity(path.len() + 1);
    let mut segments = path.split(|byte| is_slash(*byte)).peekable();

    while let Some(segment) = segments.next() {
        let is_last = segments.peek().is_none();

        if segment.is_empty() {
            if normalized.is_empty() && !is_last && absolute {
                normalized.push(b'/');
            }
        } else if segment == b"." {
            // A `.` segment adds nothing.
        } else if segment == b".." {
            let end = normalized.len();
            let last = normalized
                .iter()
                .rposition(|byte| is_slash(*byte))
                .unwrap_or(0);
            let ends_with_parent = (end >= 2 && last == end - 2 && &normalized[last..] == b"..")
                || (end >= 3 && last == end - 3 && &normalized[last..] == b"/..");

            if normalized.is_empty() || ends_with_parent {
                if !normalized.is_empty() && normalized.last() != Some(&b'/') {
                    normalized.push(b'/');
                }
                normalized.extend_from_slice(b"..");
            } else if last == 0 && normalized[0] == b'/' {
                normalized.truncate(1);
            } else {
                normalized.truncate(last);
            }
        } else {
            if !normalized.is_empty() && normalized.last() != Some(&b'/') {
                normalized.push(b'/');
            }
            normalized.extend_from_slice(segment);
        }
    }

    if normalized.is_empty() {
        normalized.push(if absolute { b'/' } else { b'.' });
    }
    if has_trailing_slash && !normalized.last().is_some_and(|byte| is_slash(*byte)) {
        normalized.push(b'/');
    }

    normalized
}

fn is_current_directory(path: &[u8]) -> bool {
    path == b"." || path == b"./"
}

/// uvwasi__is_path_sandboxed(). `length` is the length uvwasi believes the path has.
fn is_sandboxed(path: &[u8], length: usize, descriptor_path: &[u8]) -> bool {
    if is_absolute(descriptor_path) {
        return path.starts_with(descriptor_path);
    }

    if is_current_directory(descriptor_path) {
        let parent = byte_at(path, 0) == b'.' && byte_at(path, 1) == b'.';
        return !((length == 2 && parent) || (length > 2 && parent && byte_at(path, 2) == b'/'));
    }

    if !path.starts_with(descriptor_path) {
        return false;
    }

    let mut rest = &path[descriptor_path.len()..];
    let mut remaining = length as isize - descriptor_path.len() as isize;
    if remaining < 2 {
        return true;
    }
    if byte_at(rest, 0) == b'/' {
        rest = &rest[1..];
        remaining -= 1;
    }

    let parent = byte_at(rest, 0) == b'.' && byte_at(rest, 1) == b'.';
    !((remaining == 2 && parent) || (remaining > 2 && parent && byte_at(rest, 2) == b'/'))
}

/// uvwasi__resolve_path_to_host(): replace the descriptor's path at the start of a
/// normalized path with its host path.
fn to_host(entry: &Entry, normalized: &[u8], length: usize) -> Vec<u8> {
    let fake_length = if is_current_directory(&entry.normalized_path) {
        0
    } else {
        entry.normalized_path.len()
    };
    let stripped = normalized.get(fake_length..).unwrap_or_default();
    let stripped_length = length as isize - fake_length as isize;

    let mut resolved = entry.real_path.clone();
    let real_length = resolved.len();
    if stripped_length > 1 || (stripped_length == 1 && byte_at(stripped, 0) != b'/') {
        if byte_at(stripped, 0) != b'/' {
            resolved.push(b'/');
        }
        resolved.extend_from_slice(stripped);
    }

    if cfg!(windows) {
        for byte in &mut resolved[real_length..] {
            if *byte == b'/' {
                *byte = b'\\';
            }
        }
    }

    resolved
}

/// uvwasi__resolve_path(): the host path of a guest path relative to a descriptor,
/// following symbolic links in its last segment if `flags` asks for it.
pub fn resolve(entry: &Entry, path: &[u8], flags: u32) -> Result<Vec<u8>, Errno> {
    if is_absolute(path) {
        return Err(ENOTCAPABLE);
    }

    let mut input = path.to_vec();
    let mut follows = 0;

    loop {
        // A path may end with NUL but contain no other.
        let Some((_, body)) = input.split_last() else {
            return Err(EINVAL);
        };
        if body.contains(&0) {
            return Err(EINVAL);
        }
        let text = match input.last() {
            Some(0) => body,
            _ => &input[..],
        };

        let (normalized, length) = if is_absolute(text) {
            let normalized = normalize(text);
            if !is_sandboxed(&normalized, input.len(), &entry.normalized_path) {
                return Err(ENOTCAPABLE);
            }
            (normalized, input.len())
        } else {
            let normalized = normalize(&combine(&entry.normalized_path, text));
            if !is_sandboxed(&normalized, normalized.len(), &entry.normalized_path) {
                return Err(ENOTCAPABLE);
            }
            let length = normalized.len();
            (normalized, length)
        };

        let host_path = to_host(entry, &normalized, length);
        if flags & LOOKUP_SYMLINK_FOLLOW == 0 {
            return Ok(host_path);
        }

        let Some(target) = host::follow_link(&host::host_path(&host_path))? else {
            return Ok(host_path);
        };

        follows += 1;
        if follows >= MAX_SYMLINK_FOLLOWS {
            return Err(ELOOP);
        }

        input = if is_absolute(&target) {
            target
        } else {
            combine(&combine(&normalized, b".."), &target)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::normalize;

    fn normalized(path: &str) -> String {
        String::from_utf8(normalize(path.as_bytes())).unwrap()
    }

    #[test]
    fn normalizes_like_uvwasi() {
        let cases = [
            ("", "."),
            (".", "."),
            ("./", "./"),
            ("/", "/"),
            ("//a//b", "/a/b"),
            ("/a/./b/", "/a/b/"),
            ("/a/../b", "/b"),
            ("/a/..", "/"),
            ("/..", "/"),
            ("a/../..", ".."),
            ("../a/../..", "../.."),
            ("../../x", "../../x"),
            ("a/b/../../c", "c"),
            ("/sandbox/./x/../y", "/sandbox/y"),
        ];

        for (input, expected) in cases {
            assert_eq!(normalized(input), expected, "{input:?}");
        }
    }
}
