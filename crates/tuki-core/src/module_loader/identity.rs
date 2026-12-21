//! Filesystem locations and URL module identities are separate representations.

use std::{
    io,
    path::{Path, PathBuf},
};
use tuki_url_native::Url;

use crate::vfs::Vfs;

pub(crate) fn is_file_url(value: &str) -> bool {
    value
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file:"))
}

pub fn file_url(path: &Path) -> io::Result<Url> {
    tuki_url_native::file_url(path)
}

pub fn file_path(identity: &str) -> io::Result<PathBuf> {
    if !is_file_url(identity) {
        return Ok(PathBuf::from(identity));
    }

    let url = parse_file_url(identity)?;

    tuki_url_native::file_path(&url).map_err(|_| invalid("Invalid file URL path"))
}

pub fn parse_file_url(identity: &str) -> io::Result<Url> {
    let url = Url::parse(identity, None).map_err(|error| invalid(&error.to_string()))?;

    if url.protocol() != "file:" || !url.username().is_empty() || !url.password().is_empty() {
        return Err(invalid("Expected a local file URL"));
    }

    let mut escaped = url.pathname().as_bytes().iter().copied();

    while let Some(byte) = escaped.next() {
        if byte == b'%'
            && (!escaped.next().is_some_and(|byte| byte.is_ascii_hexdigit())
                || !escaped.next().is_some_and(|byte| byte.is_ascii_hexdigit()))
        {
            return Err(invalid("Invalid percent encoding in file URL"));
        }
    }

    let path = url.pathname().to_ascii_lowercase();

    if path.contains("%2f") || path.contains("%5c") {
        return Err(invalid("File URLs cannot contain encoded path separators"));
    }

    // Validate the host and drive letter before accepting the module identity.
    tuki_url_native::file_path(&url).map_err(|_| invalid("Invalid file URL host or path"))?;

    Ok(url)
}

/// The canonical identity of a `file:` URL. Paths below the root of `vfs` resolve in
/// that embedded filesystem.
pub fn canonical_url(vfs: Option<&Vfs>, mut url: Url, must_exist: bool) -> io::Result<String> {
    let path = file_path(url.as_str())?;
    let canonical = canonical_path(vfs, &path, must_exist)?;
    let trailing_slash = url.pathname().ends_with('/');
    let query = url
        .has_search()
        .then(|| url.search().strip_prefix('?').unwrap_or("").to_owned());
    let fragment = url
        .has_hash()
        .then(|| url.hash().strip_prefix('#').unwrap_or("").to_owned());

    url = file_url(&canonical)?;

    if trailing_slash && !url.pathname().ends_with('/') {
        url.set_pathname(Some(&format!("{}/", url.pathname())))
            .map_err(|_| invalid("Invalid file URL path"))?;
    }

    url.set_search(query.as_ref().map(|value| format!("?{value}")).as_deref());
    url.set_hash(
        fragment
            .as_ref()
            .map(|value| format!("#{value}"))
            .as_deref(),
    );

    Ok(url.into())
}

pub fn source_identity(vfs: Option<&Vfs>, path: &str, must_exist: bool) -> io::Result<String> {
    let url = if is_file_url(path) {
        parse_file_url(path)?
    } else {
        let path = std::env::current_dir()?.join(path);

        // Keep the loader's URL path validation for host paths as well.
        parse_file_url(file_url(&path)?.as_str())?;

        // Resolve OS symlinks before Ada removes URL dot segments. A path through
        // a symlink followed by ".." must retain filesystem traversal semantics.
        return Ok(file_url(&canonical_path(vfs, &path, must_exist)?)?.into());
    };

    canonical_url(vfs, url, must_exist)
}

fn canonical_path(vfs: Option<&Vfs>, path: &Path, must_exist: bool) -> io::Result<PathBuf> {
    match crate::vfs::real_path(vfs, path) {
        Ok(path) => Ok(path),
        Err(error) if !must_exist && error.kind() == io::ErrorKind::NotFound => Ok(normalize(path)),
        Err(error) => Err(error),
    }
}

fn normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();

    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component),
        }
    }

    normalized
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}
