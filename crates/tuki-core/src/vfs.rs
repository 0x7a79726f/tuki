//! The read-only filesystem of a standalone executable.
//!
//! `tuki compile` embeds an application's modules, files and `node:sea` assets in the
//! executable. At run time the files appear under [`root`], a directory that cannot
//! exist on the host. A runtime built with a [`Vfs`] serves every path under that root
//! from the embedded data, never from the host, and rejects writes there. Other paths
//! use the host filesystem.
//!
//! The payload is `MAGIC`, the header length as a little-endian `u64`, the JSON header,
//! the file data, then the payload length as a `u64` and `TRAILER`. Nothing in it
//! depends on alignment, so it can be read from any address in the executable image.

use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::values::Ctx;

const MAGIC: &[u8; 8] = b"TUKIVFS1";
const TRAILER: &[u8; 8] = b"TUKIEND1";
const MAX_SYMLINKS: usize = 40;

/// The bytes after the payload: its length and [`TRAILER`].
pub const TRAILER_LENGTH: usize = 16;

/// The directory embedded files appear under on this platform.
pub fn root() -> &'static Path {
    Path::new(root_text(cfg!(windows)))
}

/// The embedded root on a Windows or POSIX target.
pub fn root_text(windows: bool) -> &'static str {
    if windows { r"B:\$tuki" } else { "/$tuki" }
}

/// The `file:` URL of the embedded file at `relative`, a `/`-separated path below the
/// root, as the runtime of a Windows or POSIX target spells its module identity.
pub fn file_url(windows: bool, relative: &str) -> String {
    let mut url = String::from(if windows {
        "file:///B:/$tuki"
    } else {
        "file:///$tuki"
    });

    for segment in relative.split('/').filter(|segment| !segment.is_empty()) {
        url.push('/');
        tuki_url_native::encode_path_segment(&mut url, segment, windows);
    }

    url
}

/// Whether the payload ends at `end` in `bytes`, and where it starts. Readers that scan
/// an executable file use it to find a payload without parsing the executable format.
pub fn payload_start(bytes: &[u8], end: usize) -> Option<usize> {
    let trailer = end.checked_sub(TRAILER_LENGTH)?;

    if bytes.get(trailer + 8..end)? != TRAILER {
        return None;
    }

    let length = u64::from_le_bytes(bytes.get(trailer..trailer + 8)?.try_into().ok()?);

    end.checked_sub(usize::try_from(length).ok()?)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Span(u64, u64);

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum EntryRecord {
    File {
        path: String,
        data: Span,
        #[serde(default)]
        executable: bool,
    },
    Directory {
        path: String,
    },
    Symlink {
        path: String,
        target: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ModuleRecord {
    path: String,
    commonjs: bool,
    code: Span,
    source_map: Option<Span>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssetRecord {
    key: String,
    data: Span,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Header {
    entrypoint: String,
    modified_ms: u64,
    entries: Vec<EntryRecord>,
    modules: Vec<ModuleRecord>,
    assets: Vec<AssetRecord>,
    #[serde(default)]
    options: serde_json::Value,
}

/// The kind of an embedded entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Directory,
    Symlink,
}

/// The metadata of an embedded entry.
#[derive(Clone, Copy, Debug)]
pub struct Metadata {
    pub kind: EntryKind,
    pub len: u64,
    pub executable: bool,
    /// A number that identifies the entry within this filesystem, like an inode.
    pub ino: u64,
    pub modified: SystemTime,
}

impl Metadata {
    pub fn is_file(&self) -> bool {
        self.kind == EntryKind::File
    }

    pub fn is_dir(&self) -> bool {
        self.kind == EntryKind::Directory
    }

    pub fn is_symlink(&self) -> bool {
        self.kind == EntryKind::Symlink
    }

    /// The POSIX mode, with the file type bits. Embedded entries are never writable.
    pub fn mode(&self) -> u32 {
        match self.kind {
            EntryKind::File if self.executable => 0o100555,
            EntryKind::File => 0o100444,
            EntryKind::Directory => 0o040555,
            EntryKind::Symlink => 0o120777,
        }
    }
}

/// A directory entry and its kind, as `readdir` reports it without following links.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub kind: EntryKind,
}

/// JavaScript that `tuki compile` produced from a TypeScript or JSX module.
pub struct EmbeddedModule<'a> {
    pub code: &'a str,
    pub source_map: Option<&'a str>,
    /// Whether the code was produced for the CommonJS wrapper.
    pub commonjs: bool,
}

enum Data {
    Static(&'static [u8]),
    Owned(Box<[u8]>),
}

impl Data {
    fn bytes(&self) -> &[u8] {
        match self {
            Self::Static(bytes) => bytes,
            Self::Owned(bytes) => bytes,
        }
    }
}

enum NodeKind {
    File {
        start: usize,
        end: usize,
        executable: bool,
    },
    Directory {
        children: Vec<String>,
    },
    Symlink {
        target: Vec<String>,
    },
}

struct Node {
    /// The `/`-separated path below the root, as it was embedded.
    path: String,
    ino: u64,
    kind: NodeKind,
}

struct Module {
    code: (usize, usize),
    source_map: Option<(usize, usize)>,
    commonjs: bool,
}

/// An embedded, immutable filesystem. It is shared by a runtime and its workers.
pub struct Vfs {
    root: PathBuf,
    data: Data,
    /// The offset of the file data in `data`.
    base: usize,
    nodes: HashMap<String, Node>,
    modules: HashMap<String, Module>,
    assets: BTreeMap<String, (usize, usize)>,
    entrypoint: String,
    modified: SystemTime,
    options: serde_json::Value,
}

impl std::fmt::Debug for Vfs {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Vfs")
            .field("root", &self.root)
            .field("entries", &self.nodes.len())
            .finish()
    }
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn not_found() -> io::Error {
    io::ErrorKind::NotFound.into()
}

/// ELOOP. `io::ErrorKind::FilesystemLoop` is not stable.
fn too_many_links() -> io::Error {
    #[cfg(unix)]
    {
        io::Error::from_raw_os_error(libc::ELOOP)
    }
    #[cfg(windows)]
    {
        // ERROR_CANT_RESOLVE_FILENAME, which libuv reports as ELOOP.
        io::Error::from_raw_os_error(1921)
    }
    #[cfg(not(any(unix, windows)))]
    {
        io::Error::other("too many symbolic links")
    }
}

/// The error for a write below the embedded root.
pub fn read_only() -> io::Error {
    io::ErrorKind::ReadOnlyFilesystem.into()
}

/// Lookups ignore case where the host filesystem usually does.
fn fold(path: &str) -> Cow<'_, str> {
    if cfg!(any(windows, target_os = "macos")) {
        Cow::Owned(path.to_lowercase())
    } else {
        Cow::Borrowed(path)
    }
}

fn join(segments: &[String]) -> String {
    segments.join("/")
}

/// Split a `/`-separated embedded path, rejecting anything but plain names.
fn segments(path: &str) -> io::Result<Vec<String>> {
    if path.is_empty() {
        return Ok(Vec::new());
    }

    path.split('/')
        .map(|segment| {
            if segment.is_empty()
                || segment == "."
                || segment == ".."
                || segment.contains(['\\', '\0'])
            {
                Err(invalid(format!("Invalid embedded path {path:?}")))
            } else {
                Ok(segment.to_owned())
            }
        })
        .collect()
}

impl Vfs {
    /// Read a payload that stays mapped for the life of the process, such as a section
    /// of the running executable.
    pub fn from_static(payload: &'static [u8]) -> io::Result<Self> {
        Self::parse(Data::Static(payload))
    }

    /// Read a payload from owned bytes.
    pub fn from_bytes(payload: Vec<u8>) -> io::Result<Self> {
        Self::parse(Data::Owned(payload.into_boxed_slice()))
    }

    fn parse(data: Data) -> io::Result<Self> {
        let bytes = data.bytes();

        if bytes.len() < MAGIC.len() + 8 + TRAILER_LENGTH || &bytes[..MAGIC.len()] != MAGIC {
            return Err(invalid("Not a Tuki application payload"));
        }
        if payload_start(bytes, bytes.len()) != Some(0) {
            return Err(invalid("Truncated Tuki application payload"));
        }

        let length = u64::from_le_bytes(bytes[8..16].try_into().map_err(|_| invalid("header"))?);
        let header_end = usize::try_from(length)
            .ok()
            .and_then(|length| length.checked_add(16))
            .filter(|end| *end <= bytes.len() - TRAILER_LENGTH)
            .ok_or_else(|| invalid("Invalid Tuki application header length"))?;
        let header: Header = serde_json::from_slice(&bytes[16..header_end])
            .map_err(|error| invalid(format!("Invalid Tuki application header: {error}")))?;
        let data_length = bytes.len() - TRAILER_LENGTH - header_end;
        let span = |span: Span| -> io::Result<(usize, usize)> {
            let start = usize::try_from(span.0).ok();
            let end = start
                .zip(usize::try_from(span.1).ok())
                .and_then(|(start, length)| {
                    start.checked_add(length).filter(|end| *end <= data_length)
                });

            match (start, end) {
                (Some(start), Some(end)) => Ok((start, end)),
                _ => Err(invalid("Embedded data is out of range")),
            }
        };
        let text = |range: (usize, usize)| -> io::Result<()> {
            std::str::from_utf8(&bytes[header_end + range.0..header_end + range.1])
                .map(drop)
                .map_err(|_| invalid("Embedded module is not UTF-8"))
        };
        let modified = UNIX_EPOCH + Duration::from_millis(header.modified_ms);
        let mut vfs = Self {
            root: root().to_path_buf(),
            base: header_end,
            nodes: HashMap::new(),
            modules: HashMap::new(),
            assets: BTreeMap::new(),
            entrypoint: header.entrypoint,
            modified,
            options: header.options,
            data: Data::Static(&[]),
        };

        vfs.insert(
            Vec::new(),
            NodeKind::Directory {
                children: Vec::new(),
            },
        )?;

        for entry in header.entries {
            match entry {
                EntryRecord::File {
                    path,
                    data,
                    executable,
                } => {
                    let (start, end) = span(data)?;

                    vfs.insert(
                        segments(&path)?,
                        NodeKind::File {
                            start,
                            end,
                            executable,
                        },
                    )?;
                }
                EntryRecord::Directory { path } => {
                    let path = segments(&path)?;

                    if !vfs.nodes.contains_key(fold(&join(&path)).as_ref()) {
                        vfs.insert(
                            path,
                            NodeKind::Directory {
                                children: Vec::new(),
                            },
                        )?;
                    }
                }
                EntryRecord::Symlink { path, target } => {
                    let target = segments(&target)?;

                    vfs.insert(segments(&path)?, NodeKind::Symlink { target })?;
                }
            }
        }

        for module in header.modules {
            let code = span(module.code)?;
            let source_map = module.source_map.map(span).transpose()?;

            text(code)?;
            if let Some(source_map) = source_map {
                text(source_map)?;
            }

            let key = fold(&join(&segments(&module.path)?)).into_owned();

            vfs.modules.insert(
                key,
                Module {
                    code,
                    source_map,
                    commonjs: module.commonjs,
                },
            );
        }

        for asset in header.assets {
            let range = span(asset.data)?;

            if vfs.assets.insert(asset.key.clone(), range).is_some() {
                return Err(invalid(format!("Duplicate asset {:?}", asset.key)));
            }
        }

        vfs.data = data;

        if !vfs.nodes.contains_key(fold(&vfs.entrypoint).as_ref()) {
            return Err(invalid("The application entrypoint is not embedded"));
        }

        Ok(vfs)
    }

    /// Insert a node and any missing parent directories.
    fn insert(&mut self, path: Vec<String>, kind: NodeKind) -> io::Result<()> {
        let key = fold(&join(&path)).into_owned();

        if self.nodes.contains_key(&key) {
            return Err(invalid(format!(
                "Duplicate embedded path {:?}",
                join(&path)
            )));
        }

        if let Some((name, parent)) = path.split_last() {
            let parent_key = fold(&join(parent)).into_owned();

            if !self.nodes.contains_key(&parent_key) {
                self.insert(
                    parent.to_vec(),
                    NodeKind::Directory {
                        children: Vec::new(),
                    },
                )?;
            }

            match self.nodes.get_mut(&parent_key).map(|node| &mut node.kind) {
                Some(NodeKind::Directory { children }) => {
                    let position = children.binary_search(name).unwrap_or_else(|index| index);

                    children.insert(position, name.clone());
                }
                _ => {
                    return Err(invalid(format!(
                        "Embedded path {:?} is below a file",
                        join(&path)
                    )));
                }
            }
        }

        let ino = self.nodes.len() as u64 + 1;

        self.nodes.insert(
            key,
            Node {
                path: join(&path),
                ino,
                kind,
            },
        );

        Ok(())
    }

    /// The directory the embedded files appear under.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The path of the application entrypoint.
    pub fn entrypoint(&self) -> PathBuf {
        self.host_path(&self.entrypoint)
    }

    /// Settings the tool that built the payload stored for itself.
    pub fn options(&self) -> &serde_json::Value {
        &self.options
    }

    /// When the payload was built. Every entry reports it as its times.
    pub fn modified(&self) -> SystemTime {
        self.modified
    }

    fn host_path(&self, relative: &str) -> PathBuf {
        let mut path = self.root.clone();

        path.extend(relative.split('/').filter(|segment| !segment.is_empty()));
        path
    }

    /// The segments of `path` below the root, or `None` when it is outside the root.
    /// `.` and `..` are resolved lexically.
    fn relative(&self, path: &Path) -> Option<Vec<String>> {
        let mut components = path.components();

        for expected in self.root.components() {
            if !components
                .next()
                .is_some_and(|actual| same_component(expected, actual))
            {
                return None;
            }
        }

        let mut segments = Vec::new();

        for component in components {
            match component {
                Component::CurDir => {}
                Component::ParentDir => {
                    segments.pop()?;
                }
                Component::Normal(name) => segments.push(name.to_str()?.to_owned()),
                Component::RootDir | Component::Prefix(_) => return None,
            }
        }

        // A component `components()` skipped, such as a trailing `.`, cannot leave
        // the root. A `..` that leaves it makes the whole path a host path.
        Some(segments)
    }

    /// Whether `path` is below the embedded root, whether or not it exists.
    pub fn contains(&self, path: &Path) -> bool {
        self.relative(path).is_some()
    }

    /// Walk to the node for `segments`, following symbolic links. The last link is
    /// followed only with `follow_last`. Returns the canonical segments.
    fn walk(&self, segments: Vec<String>, follow_last: bool) -> io::Result<(Vec<String>, &Node)> {
        let mut pending: VecDeque<String> = segments.into();
        let mut current: Vec<String> = Vec::new();
        let mut links = 0;
        let mut node = self.node(&[]).ok_or_else(not_found)?;

        while let Some(segment) = pending.pop_front() {
            if !matches!(node.kind, NodeKind::Directory { .. }) {
                return Err(io::ErrorKind::NotADirectory.into());
            }

            current.push(segment);

            let child = self.node(&current).ok_or_else(not_found)?;

            // Report the name as it was embedded, not as it was requested.
            if let (Some(name), Some(last)) = (child.path.rsplit('/').next(), current.last_mut()) {
                *last = name.to_owned();
            }

            match &child.kind {
                NodeKind::Symlink { target } if follow_last || !pending.is_empty() => {
                    links += 1;

                    if links > MAX_SYMLINKS {
                        return Err(too_many_links());
                    }

                    for segment in target.iter().rev() {
                        pending.push_front(segment.clone());
                    }

                    current.clear();
                    node = self.node(&[]).ok_or_else(not_found)?;
                }
                _ => node = child,
            }
        }

        Ok((current, node))
    }

    fn node(&self, segments: &[String]) -> Option<&Node> {
        self.nodes.get(fold(&join(segments)).as_ref())
    }

    fn lookup(&self, path: &Path, follow: bool) -> io::Result<(Vec<String>, &Node)> {
        let segments = self.relative(path).ok_or_else(not_found)?;

        self.walk(segments, follow)
    }

    fn metadata_of(&self, node: &Node) -> Metadata {
        let (kind, len, executable) = match &node.kind {
            NodeKind::File {
                start,
                end,
                executable,
            } => (EntryKind::File, (end - start) as u64, *executable),
            NodeKind::Directory { .. } => (EntryKind::Directory, 4096, false),
            NodeKind::Symlink { target } => (EntryKind::Symlink, join(target).len() as u64, false),
        };

        Metadata {
            kind,
            len,
            executable,
            ino: node.ino,
            modified: self.modified,
        }
    }

    /// The contents of the file at `path`, following links.
    pub fn read(&self, path: &Path) -> io::Result<&[u8]> {
        let (_, node) = self.lookup(path, true)?;

        match node.kind {
            NodeKind::File { start, end, .. } => Ok(self.slice(start, end)),
            NodeKind::Directory { .. } => Err(io::ErrorKind::IsADirectory.into()),
            NodeKind::Symlink { .. } => Err(not_found()),
        }
    }

    fn slice(&self, start: usize, end: usize) -> &[u8] {
        &self.data.bytes()[self.base + start..self.base + end]
    }

    /// The metadata of the entry at `path`, following links.
    pub fn metadata(&self, path: &Path) -> io::Result<Metadata> {
        self.lookup(path, true)
            .map(|(_, node)| self.metadata_of(node))
    }

    /// The metadata of the entry at `path`, without following a final link.
    pub fn symlink_metadata(&self, path: &Path) -> io::Result<Metadata> {
        self.lookup(path, false)
            .map(|(_, node)| self.metadata_of(node))
    }

    /// The absolute target of the link at `path`.
    pub fn read_link(&self, path: &Path) -> io::Result<PathBuf> {
        match &self.lookup(path, false)?.1.kind {
            NodeKind::Symlink { target } => Ok(self.host_path(&join(target))),
            _ => Err(io::ErrorKind::InvalidInput.into()),
        }
    }

    /// The path of the entry at `path` with every link resolved.
    pub fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        let (segments, _) = self.lookup(path, true)?;

        Ok(self.host_path(&join(&segments)))
    }

    /// The entries of the directory at `path`, sorted by name.
    pub fn read_dir(&self, path: &Path) -> io::Result<Vec<DirEntry>> {
        let (segments, node) = self.lookup(path, true)?;
        let NodeKind::Directory { children } = &node.kind else {
            return Err(io::ErrorKind::NotADirectory.into());
        };
        let mut entries = Vec::with_capacity(children.len());

        for name in children {
            let mut child = segments.clone();

            child.push(name.clone());

            let kind = match self.node(&child).map(|node| &node.kind) {
                Some(NodeKind::File { .. }) => EntryKind::File,
                Some(NodeKind::Directory { .. }) => EntryKind::Directory,
                Some(NodeKind::Symlink { .. }) => EntryKind::Symlink,
                None => continue,
            };

            entries.push(DirEntry {
                name: name.clone(),
                kind,
            });
        }

        Ok(entries)
    }

    /// The JavaScript compiled ahead of time for the module at `path`, if any.
    pub fn module(&self, path: &Path) -> Option<EmbeddedModule<'_>> {
        let (segments, _) = self.lookup(path, true).ok()?;
        let module = self.modules.get(fold(&join(&segments)).as_ref())?;
        let text = |(start, end): (usize, usize)| {
            // Validated as UTF-8 when the payload was parsed.
            std::str::from_utf8(self.slice(start, end)).ok()
        };

        Some(EmbeddedModule {
            code: text(module.code)?,
            source_map: module.source_map.and_then(text),
            commonjs: module.commonjs,
        })
    }

    /// The `node:sea` asset stored under `key`.
    pub fn asset(&self, key: &str) -> Option<&[u8]> {
        self.assets
            .get(key)
            .map(|&(start, end)| self.slice(start, end))
    }

    /// The keys of every `node:sea` asset, sorted.
    pub fn asset_keys(&self) -> impl Iterator<Item = &str> {
        self.assets.keys().map(String::as_str)
    }

    /// Copy the embedded file at `path` to the host so that the operating system can
    /// load it, as native addons require. Files are named after their contents and
    /// reused by later runs.
    pub fn extract(&self, path: &Path) -> io::Result<PathBuf> {
        let canonical = self.canonicalize(path)?;
        let bytes = self.read(&canonical)?;
        let name = canonical
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(not_found)?;
        let directory = extraction_directory()?;
        let target = directory.join(format!("{:016x}-{name}", fnv1a(bytes)));

        if fs::read(&target).is_ok_and(|existing| existing == bytes) {
            return Ok(target);
        }

        static COUNTER: AtomicU64 = AtomicU64::new(0);

        let temporary = directory.join(format!(
            ".{}-{}-{name}.tmp",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));

        let written = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .and_then(|mut file| {
                use std::io::Write;

                file.write_all(bytes)?;
                file.sync_all()
            })
            .and_then(|()| fs::rename(&temporary, &target));

        if let Err(error) = written {
            let _ = fs::remove_file(&temporary);

            // Another process may have extracted the same file, which Windows does not
            // let a rename replace while it is loaded.
            if !fs::read(&target).is_ok_and(|existing| existing == bytes) {
                return Err(error);
            }
        }

        Ok(target)
    }
}

#[cfg(windows)]
fn same_component(expected: Component<'_>, actual: Component<'_>) -> bool {
    use std::path::Prefix;

    match (expected, actual) {
        (Component::Prefix(expected), Component::Prefix(actual)) => {
            let letter = |prefix: Prefix<'_>| match prefix {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                    Some(letter.to_ascii_uppercase())
                }
                _ => None,
            };

            letter(expected.kind()).is_some() && letter(expected.kind()) == letter(actual.kind())
        }
        (Component::Normal(expected), Component::Normal(actual)) => expected
            .to_str()
            .zip(actual.to_str())
            .is_some_and(|(expected, actual)| expected.eq_ignore_ascii_case(actual)),
        (expected, actual) => expected == actual,
    }
}

#[cfg(not(windows))]
fn same_component(expected: Component<'_>, actual: Component<'_>) -> bool {
    expected == actual
}

/// FNV-1a: a stable content hash for extracted file names. The content is compared
/// before an extracted file is reused, so collisions cannot load the wrong file.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
    })
}

/// A directory for extracted files that only the current user can write to, so that
/// nobody else can replace a library before it is loaded.
#[cfg(unix)]
fn extraction_directory() -> io::Result<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};

    // SAFETY: getuid has no preconditions and cannot fail.
    let user = unsafe { libc::getuid() };
    let directory = std::env::temp_dir().join(format!("tuki-native-{user}"));

    match fs::DirBuilder::new().mode(0o700).create(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }

    let metadata = fs::symlink_metadata(&directory)?;

    if !metadata.is_dir() || metadata.uid() != user || metadata.mode() & 0o022 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{} is not a private directory of the current user",
                directory.display()
            ),
        ));
    }

    Ok(directory)
}

/// The temporary directory on Windows is private to the user.
#[cfg(not(unix))]
fn extraction_directory() -> io::Result<PathBuf> {
    let directory = std::env::temp_dir().join("tuki-native");

    fs::create_dir_all(&directory)?;

    Ok(directory)
}

/// Builds the payload that `tuki compile` embeds in an executable.
#[derive(Default)]
pub struct VfsBuilder {
    data: Vec<u8>,
    entries: BTreeMap<String, EntryRecord>,
    modules: Vec<ModuleRecord>,
    assets: BTreeMap<String, Span>,
    options: serde_json::Value,
}

impl VfsBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    fn store(&mut self, bytes: &[u8]) -> Span {
        let span = Span(self.data.len() as u64, bytes.len() as u64);

        self.data.extend_from_slice(bytes);
        span
    }

    fn entry(&mut self, path: &str, record: EntryRecord) -> io::Result<()> {
        segments(path)?;

        if self.entries.insert(path.to_owned(), record).is_some() {
            return Err(invalid(format!("Duplicate embedded path {path:?}")));
        }

        Ok(())
    }

    /// Add a file at `path`, a `/`-separated path below the root.
    pub fn add_file(&mut self, path: &str, bytes: &[u8], executable: bool) -> io::Result<()> {
        let data = self.store(bytes);

        self.entry(
            path,
            EntryRecord::File {
                path: path.to_owned(),
                data,
                executable,
            },
        )
    }

    /// Add an empty directory. Directories that contain entries need not be added.
    pub fn add_directory(&mut self, path: &str) -> io::Result<()> {
        self.entry(
            path,
            EntryRecord::Directory {
                path: path.to_owned(),
            },
        )
    }

    /// Add a link at `path` to `target`, both below the root.
    pub fn add_symlink(&mut self, path: &str, target: &str) -> io::Result<()> {
        segments(target)?;

        self.entry(
            path,
            EntryRecord::Symlink {
                path: path.to_owned(),
                target: target.to_owned(),
            },
        )
    }

    /// Store JavaScript compiled ahead of time for the embedded module at `path`.
    pub fn add_module(
        &mut self,
        path: &str,
        code: &str,
        source_map: Option<&str>,
        commonjs: bool,
    ) -> io::Result<()> {
        segments(path)?;

        let code = self.store(code.as_bytes());
        let source_map = source_map.map(|map| self.store(map.as_bytes()));

        self.modules.push(ModuleRecord {
            path: path.to_owned(),
            commonjs,
            code,
            source_map,
        });

        Ok(())
    }

    /// Add a `node:sea` asset.
    pub fn add_asset(&mut self, key: &str, bytes: &[u8]) -> io::Result<()> {
        if self.assets.contains_key(key) {
            return Err(invalid(format!("Duplicate asset key {key:?}")));
        }

        let span = self.store(bytes);

        self.assets.insert(key.to_owned(), span);
        Ok(())
    }

    /// Store settings for the tool that reads the payload.
    pub fn set_options(&mut self, options: serde_json::Value) {
        self.options = options;
    }

    pub fn has_path(&self, path: &str) -> bool {
        self.entries.contains_key(path)
    }

    /// Serialize the payload with `entrypoint`, a file added with [`Self::add_file`].
    pub fn build(self, entrypoint: &str, modified: SystemTime) -> io::Result<Vec<u8>> {
        if !matches!(self.entries.get(entrypoint), Some(EntryRecord::File { .. })) {
            return Err(invalid("The entrypoint must be an embedded file"));
        }

        let header = Header {
            entrypoint: entrypoint.to_owned(),
            modified_ms: modified
                .duration_since(UNIX_EPOCH)
                .map_or(0, |duration| duration.as_millis() as u64),
            entries: self.entries.into_values().collect(),
            modules: self.modules,
            assets: self
                .assets
                .into_iter()
                .map(|(key, data)| AssetRecord { key, data })
                .collect(),
            options: self.options,
        };
        let header = serde_json::to_vec(&header).map_err(io::Error::other)?;
        let mut payload = Vec::with_capacity(16 + header.len() + self.data.len() + TRAILER_LENGTH);

        payload.extend_from_slice(MAGIC);
        payload.extend_from_slice(&(header.len() as u64).to_le_bytes());
        payload.extend_from_slice(&header);
        payload.extend_from_slice(&self.data);

        let length = (payload.len() + TRAILER_LENGTH) as u64;

        payload.extend_from_slice(&length.to_le_bytes());
        payload.extend_from_slice(TRAILER);

        Ok(payload)
    }
}

/// The embedded filesystem of the runtime that owns `ctx`, if it has one.
pub fn current(ctx: Ctx<'_>) -> crate::values::Result<Option<Arc<Vfs>>> {
    Ok(crate::runtime::host::resolution(ctx)?.vfs().cloned())
}

/// Resolve the links in `path`, from the embedded filesystem for paths below its root.
pub fn real_path(vfs: Option<&Vfs>, path: &Path) -> io::Result<PathBuf> {
    match vfs {
        Some(vfs) if vfs.contains(path) => vfs.canonicalize(path),
        _ => crate::paths::real_path(path),
    }
}

/// Read a whole file, from the embedded filesystem for paths below its root.
pub fn read(vfs: Option<&Vfs>, path: &Path) -> io::Result<Cow<'static, [u8]>> {
    match vfs {
        Some(vfs) if vfs.contains(path) => Ok(Cow::Owned(vfs.read(path)?.to_vec())),
        _ => fs::read(path).map(Cow::Owned),
    }
}

/// Read a whole UTF-8 file, from the embedded filesystem for paths below its root.
pub fn read_to_string(vfs: Option<&Vfs>, path: &Path) -> io::Result<String> {
    match vfs {
        Some(vfs) if vfs.contains(path) => {
            String::from_utf8(vfs.read(path)?.to_vec()).map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "stream did not contain valid UTF-8",
                )
            })
        }
        _ => fs::read_to_string(path),
    }
}

/// Files and links that module resolution read, which a standalone executable must
/// contain for resolution to give the same result. Only packaging tools record them.
#[derive(Default, Debug)]
pub struct FileAccessLog(Mutex<AccessedFiles>);

#[derive(Default, Clone, Debug)]
pub struct AccessedFiles {
    /// Files that were read, such as `package.json`.
    pub files: BTreeSet<PathBuf>,
    /// Links that were followed, and their targets.
    pub symlinks: BTreeMap<PathBuf, PathBuf>,
}

impl FileAccessLog {
    pub fn snapshot(&self) -> AccessedFiles {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub(crate) fn file(&self, path: &Path) {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .files
            .insert(path.to_path_buf());
    }

    pub(crate) fn symlink(&self, path: &Path) {
        if let Ok(target) = fs::read_link(path) {
            let target = path
                .parent()
                .map_or(target.clone(), |parent| parent.join(target));

            self.0
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .symlinks
                .insert(path.to_path_buf(), target);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vfs {
        let mut builder = VfsBuilder::new();

        builder
            .add_file("app/main.js", b"console.log(1)", false)
            .unwrap();
        builder.add_file("app/bin/tool", b"#!", true).unwrap();
        builder
            .add_file("store/pkg@1/index.js", b"module.exports = 1", false)
            .unwrap();
        builder
            .add_symlink("app/node_modules/pkg", "store/pkg@1")
            .unwrap();
        builder.add_symlink("app/loop", "app/loop").unwrap();
        builder.add_directory("app/empty").unwrap();
        builder
            .add_module("app/main.js", "compiled", Some("{}"), false)
            .unwrap();
        builder.add_asset("greeting", b"hello").unwrap();
        builder.set_options(serde_json::json!({ "answer": 42 }));

        let payload = builder
            .build("app/main.js", UNIX_EPOCH + Duration::from_secs(10))
            .unwrap();

        Vfs::from_bytes(payload).unwrap()
    }

    fn path(relative: &str) -> PathBuf {
        let mut path = root().to_path_buf();

        path.extend(relative.split('/'));
        path
    }

    #[test]
    fn reads_files_and_directories() {
        let vfs = sample();

        assert_eq!(vfs.read(&path("app/main.js")).unwrap(), b"console.log(1)");
        assert_eq!(vfs.entrypoint(), path("app/main.js"));
        assert_eq!(vfs.options()["answer"], 42);
        assert!(vfs.metadata(&path("app/bin/tool")).unwrap().executable);
        assert_eq!(
            vfs.metadata(&path("app")).unwrap().kind,
            EntryKind::Directory
        );
        assert_eq!(
            vfs.read_dir(&path("app")).unwrap(),
            vec![
                DirEntry {
                    name: "bin".into(),
                    kind: EntryKind::Directory
                },
                DirEntry {
                    name: "empty".into(),
                    kind: EntryKind::Directory
                },
                DirEntry {
                    name: "loop".into(),
                    kind: EntryKind::Symlink
                },
                DirEntry {
                    name: "main.js".into(),
                    kind: EntryKind::File
                },
                DirEntry {
                    name: "node_modules".into(),
                    kind: EntryKind::Directory
                },
            ]
        );
        assert_eq!(
            vfs.read(&path("app")).unwrap_err().kind(),
            io::ErrorKind::IsADirectory
        );
        assert_eq!(
            vfs.read(&path("app/missing")).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        assert_eq!(
            vfs.read(&path("app/main.js/child")).unwrap_err().kind(),
            io::ErrorKind::NotADirectory
        );
    }

    #[test]
    fn follows_links() {
        let vfs = sample();
        let linked = path("app/node_modules/pkg/index.js");

        assert_eq!(vfs.read(&linked).unwrap(), b"module.exports = 1");
        assert_eq!(
            vfs.canonicalize(&linked).unwrap(),
            path("store/pkg@1/index.js")
        );
        assert!(
            vfs.symlink_metadata(&path("app/node_modules/pkg"))
                .unwrap()
                .is_symlink()
        );
        assert!(
            vfs.metadata(&path("app/node_modules/pkg"))
                .unwrap()
                .is_dir()
        );
        assert_eq!(
            vfs.read_link(&path("app/node_modules/pkg")).unwrap(),
            path("store/pkg@1")
        );
        assert_eq!(
            vfs.metadata(&path("app/loop")).unwrap_err().raw_os_error(),
            too_many_links().raw_os_error()
        );
    }

    #[test]
    fn resolves_dot_segments_lexically() {
        let vfs = sample();

        assert!(vfs.contains(&path("app/../app/./main.js")));
        assert_eq!(
            vfs.read(&path("app/bin/../main.js")).unwrap(),
            b"console.log(1)"
        );
        assert!(!vfs.contains(&root().join("..").join("etc")));
        assert!(!vfs.contains(Path::new("/tmp")));
    }

    #[test]
    fn stores_modules_and_assets() {
        let vfs = sample();
        let module = vfs.module(&path("app/main.js")).unwrap();

        assert_eq!(module.code, "compiled");
        assert_eq!(module.source_map, Some("{}"));
        assert!(!module.commonjs);
        assert_eq!(vfs.asset("greeting"), Some(&b"hello"[..]));
        assert_eq!(vfs.asset("missing"), None);
        assert_eq!(vfs.asset_keys().collect::<Vec<_>>(), ["greeting"]);
    }

    #[test]
    fn rejects_invalid_payloads() {
        assert!(Vfs::from_bytes(b"not a payload".to_vec()).is_err());

        let mut builder = VfsBuilder::new();

        builder.add_file("main.js", b"", false).unwrap();
        assert!(builder.add_file("main.js", b"", false).is_err());
        assert!(builder.add_file("../escape.js", b"", false).is_err());
        assert!(builder.add_asset("a", b"").is_ok());
        assert!(builder.add_asset("a", b"").is_err());

        let mut payload = builder.build("main.js", UNIX_EPOCH).unwrap();

        payload.pop();
        assert!(Vfs::from_bytes(payload).is_err());
        assert!(VfsBuilder::new().build("main.js", UNIX_EPOCH).is_err());
    }

    #[test]
    fn finds_payloads_by_their_trailer() {
        let mut builder = VfsBuilder::new();

        builder.add_file("main.js", b"1", false).unwrap();

        let payload = builder.build("main.js", UNIX_EPOCH).unwrap();
        let mut image = b"executable".to_vec();

        image.extend_from_slice(&payload);

        assert_eq!(payload_start(&image, image.len()), Some(10));
        assert_eq!(payload_start(&image, image.len() - 1), None);
    }

    #[test]
    fn builds_target_urls() {
        assert_eq!(file_url(false, "src/a b.ts"), "file:///$tuki/src/a%20b.ts");
        assert_eq!(
            file_url(true, "src/main.ts"),
            "file:///B:/$tuki/src/main.ts"
        );
    }

    #[test]
    fn extracts_files_once() {
        let vfs = sample();
        let first = vfs.extract(&path("app/bin/tool")).unwrap();
        let second = vfs.extract(&path("app/bin/tool")).unwrap();

        assert_eq!(first, second);
        assert_eq!(fs::read(&first).unwrap(), b"#!");
        let _ = fs::remove_file(first);
    }
}
