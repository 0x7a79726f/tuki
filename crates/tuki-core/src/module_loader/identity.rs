//! Filesystem locations and URL module identities are separate representations.

use std::{
    io,
    path::{Path, PathBuf},
};
use url::Url;

pub(crate) fn is_file_url(value: &str) -> bool {
    value
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file:"))
}

pub fn file_url(path: &Path) -> io::Result<Url> {
    Url::from_file_path(path).map_err(|_| invalid("Cannot represent module path as a file URL"))
}

pub fn file_path(identity: &str) -> io::Result<PathBuf> {
    if !is_file_url(identity) {
        return Ok(PathBuf::from(identity));
    }

    let url = parse_file_url(identity)?;

    url.to_file_path()
        .map_err(|_| invalid("Invalid file URL path"))
}

pub fn parse_file_url(identity: &str) -> io::Result<Url> {
    let url = Url::parse(identity).map_err(|error| invalid(&error.to_string()))?;

    if url.scheme() != "file" || !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("Expected a local file URL"));
    }

    let mut escaped = url.path().as_bytes().iter().copied();

    while let Some(byte) = escaped.next() {
        if byte == b'%'
            && (!escaped.next().is_some_and(|byte| byte.is_ascii_hexdigit())
                || !escaped.next().is_some_and(|byte| byte.is_ascii_hexdigit()))
        {
            return Err(invalid("Invalid percent encoding in file URL"));
        }
    }

    let path = url.path().to_ascii_lowercase();

    if path.contains("%2f") || path.contains("%5c") {
        return Err(invalid("File URLs cannot contain encoded path separators"));
    }

    // to_file_path applies platform-specific host and drive-letter validation.
    url.to_file_path()
        .map_err(|_| invalid("Invalid file URL host or path"))?;

    Ok(url)
}

pub fn canonical_url(mut url: Url, must_exist: bool) -> io::Result<String> {
    let path = file_path(url.as_str())?;
    let canonical = match path.canonicalize() {
        Ok(path) => path,
        Err(error) if !must_exist && error.kind() == io::ErrorKind::NotFound => normalize(&path),
        Err(error) => return Err(error),
    };
    let trailing_slash = url.path().ends_with('/');
    let query = url.query().map(str::to_owned);
    let fragment = url.fragment().map(str::to_owned);

    url = file_url(&canonical)?;

    if trailing_slash && !url.path().ends_with('/') {
        url.set_path(&format!("{}/", url.path()));
    }

    url.set_query(query.as_deref());
    url.set_fragment(fragment.as_deref());

    Ok(url.into())
}

pub fn source_identity(path: &str, must_exist: bool) -> io::Result<String> {
    let url = if is_file_url(path) {
        parse_file_url(path)?
    } else {
        let path = std::env::current_dir()?.join(path);

        file_url(&path)?
    };

    canonical_url(url, must_exist)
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
