//! Filesystem locations use Ada identities, with OS paths kept separate from URLs.
use crate::Url;
use std::{
    io,
    path::{Component, Path, PathBuf},
};

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "Invalid file URL host or path")
}

/// Append one path segment to a `file:` URL the way [`file_url`] encodes it for a Windows
/// or POSIX path. Tools that describe paths for another platform use it to produce the
/// same URLs that platform's runtime does.
pub fn encode_path_segment(output: &mut String, segment: &str, windows: bool) {
    encode_component(output, segment.as_bytes(), windows);
}

fn encode_component(output: &mut String, bytes: &[u8], windows: bool) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";

    for &byte in bytes {
        // The same characters that Node's pathToFileURL() escapes.
        let encode = !(0x21..=0x7e).contains(&byte)
            || br##""#%<>?[]^`{|}~/"##.contains(&byte)
            || (!windows && byte == b'\\');

        if encode {
            output.push('%');
            output.push(char::from(HEX[(byte >> 4) as usize]));
            output.push(char::from(HEX[(byte & 15) as usize]));
        } else {
            output.push(char::from(byte));
        }
    }
}

pub fn file_url(path: &Path) -> io::Result<Url> {
    if !path.is_absolute() {
        return Err(invalid());
    }

    let mut serialized = String::from("file://");
    let mut components = path.components();
    let mut root_needs_slash = true;

    #[cfg(windows)]
    {
        use std::path::Prefix;

        match components.next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                    serialized.push('/');
                    serialized.push(char::from(letter));
                    serialized.push(':');
                }
                Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                    root_needs_slash = false;

                    // Use a host setter so delimiters cannot become URL syntax.
                    let mut host = Url::parse("file:///", None).map_err(|_| invalid())?;
                    let server = server.to_str().ok_or_else(invalid)?;

                    host.set_hostname(Some(server)).map_err(|_| invalid())?;

                    if host.hostname().is_empty() && !server.eq_ignore_ascii_case("localhost") {
                        return Err(invalid());
                    }

                    serialized.push_str(host.hostname());
                    serialized.push('/');
                    encode_component(
                        &mut serialized,
                        share.to_str().ok_or_else(invalid)?.as_bytes(),
                        true,
                    );
                }
                _ => return Err(invalid()),
            },
            _ => return Err(invalid()),
        }
    }

    #[cfg(not(windows))]
    components.next();

    for component in components {
        if component == Component::RootDir {
            continue;
        }

        root_needs_slash = false;
        serialized.push('/');

        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            encode_component(&mut serialized, component.as_os_str().as_bytes(), false);
        }
        #[cfg(not(unix))]
        encode_component(
            &mut serialized,
            component
                .as_os_str()
                .to_str()
                .ok_or_else(invalid)?
                .as_bytes(),
            cfg!(windows),
        );
    }

    if root_needs_slash {
        serialized.push('/');
    }

    Url::parse(&serialized, None).map_err(|_| invalid())
}

fn decode(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut result = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = char::from(bytes[index + 1]).to_digit(16);
            let low = char::from(bytes[index + 2]).to_digit(16);

            if let Some((high, low)) = high.zip(low) {
                result.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }

        result.push(bytes[index]);
        index += 1;
    }

    result
}

pub fn file_path(url: &Url) -> io::Result<PathBuf> {
    if url.protocol() != "file:" {
        return Err(invalid());
    }

    let bytes = decode(url.pathname());

    #[cfg(windows)]
    {
        let pathname = String::from_utf8(bytes).map_err(|_| invalid())?;
        let pathname = pathname.replace('/', "\\");
        let host = url.hostname();
        let path = if !host.is_empty() {
            format!("\\\\{host}{pathname}")
        } else {
            let path = pathname.strip_prefix('\\').ok_or_else(invalid)?;
            let bytes = path.as_bytes();

            if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
                return Err(invalid());
            }

            path.to_owned()
        };
        let path = PathBuf::from(path);

        if !path.is_absolute() {
            return Err(invalid());
        }

        Ok(path)
    }

    #[cfg(not(windows))]
    {
        if !url.hostname().is_empty() {
            return Err(invalid());
        }

        let mut bytes = bytes;
        // Preserve the loader's existing treatment of a terminal drive letter
        // even on Unix, where it is an ordinary absolute path segment.
        if bytes.len() > 2
            && bytes[bytes.len() - 2].is_ascii_alphabetic()
            && matches!(bytes.last(), Some(b':' | b'|'))
        {
            bytes.push(b'/');
        }

        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            Ok(PathBuf::from(std::ffi::OsString::from_vec(bytes)))
        }
        #[cfg(not(unix))]
        String::from_utf8(bytes)
            .map(PathBuf::from)
            .map_err(|_| invalid())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{file_path, file_url};
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt, path::Path};

    #[test]
    fn unix_file_urls_preserve_raw_bytes_and_escape_url_delimiters() {
        let path = Path::new(OsStr::from_bytes(b"/tmp/a ?#%\\\xff"));
        let url = file_url(path).unwrap();

        assert_eq!(url.as_str(), "file:///tmp/a%20%3F%23%25%5C%FF");
        assert_eq!(file_path(&url).unwrap(), path);
        assert!(file_url(Path::new("relative/file")).is_err());
    }

    #[test]
    fn unix_file_urls_escape_the_characters_that_node_escapes() {
        let path = Path::new("/tmp/RUNNER~1/[id]|name");
        let url = file_url(path).unwrap();

        assert_eq!(url.as_str(), "file:///tmp/RUNNER%7E1/%5Bid%5D%7Cname");
        assert_eq!(file_path(&url).unwrap(), path);
    }

    #[test]
    fn unix_file_urls_do_not_add_a_slash_after_colons() {
        let url = file_url(Path::new("/tmp/version1:")).unwrap();

        assert_eq!(url.as_str(), "file:///tmp/version1:");
        assert_eq!(file_path(&url).unwrap(), Path::new("/tmp/version1:"));
    }
}
