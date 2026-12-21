//! The files module resolution and loading read: the embedded filesystem of a
//! standalone executable for paths below its root, and the host filesystem otherwise.

use std::{
    io,
    path::{Path, PathBuf},
    sync::Arc,
};

use oxc_resolver::{FileMetadata, FileSystem, FileSystemOs, ResolveError};

use crate::vfs::{FileAccessLog, Vfs};

#[derive(Clone, Default)]
pub(crate) struct ModuleFiles {
    vfs: Option<Arc<Vfs>>,
    log: Option<Arc<FileAccessLog>>,
}

impl ModuleFiles {
    pub fn new(vfs: Option<Arc<Vfs>>, log: Option<Arc<FileAccessLog>>) -> Self {
        Self { vfs, log }
    }

    pub fn vfs(&self) -> Option<&Arc<Vfs>> {
        self.vfs.as_ref()
    }

    fn embedded(&self, path: &Path) -> Option<&Vfs> {
        self.vfs.as_deref().filter(|vfs| vfs.contains(path))
    }

    fn host() -> FileSystemOs {
        <FileSystemOs as FileSystem>::new()
    }

    pub fn is_file(&self, path: &Path) -> bool {
        self.metadata(path).is_ok_and(FileMetadata::is_file)
    }

    pub fn is_dir(&self, path: &Path) -> bool {
        self.metadata(path).is_ok_and(FileMetadata::is_dir)
    }

    /// Record the links on the way to `path`, which the resolver is about to
    /// canonicalize, when a packaging tool asked for them.
    pub fn note_links(&self, path: &Path) {
        if let Some(log) = &self.log
            && self.embedded(path).is_none()
        {
            record_links(log, path);
        }
    }

    pub fn read_bytes(&self, path: &Path) -> io::Result<Vec<u8>> {
        self.read(path)
    }
}

/// Record every link on the way to `path`, so that a packaging tool can recreate them.
fn record_links(log: &FileAccessLog, path: &Path) {
    let mut current = PathBuf::new();

    for component in path.components() {
        current.push(component);

        if std::fs::symlink_metadata(&current).is_ok_and(|metadata| metadata.is_symlink()) {
            log.symlink(&current);
        }
    }
}

fn metadata(vfs: &Vfs, path: &Path, follow: bool) -> io::Result<FileMetadata> {
    let metadata = if follow {
        vfs.metadata(path)?
    } else {
        vfs.symlink_metadata(path)?
    };

    Ok(FileMetadata::new(
        metadata.is_file(),
        metadata.is_dir(),
        metadata.is_symlink(),
    ))
}

impl FileSystem for ModuleFiles {
    fn new() -> Self {
        Self::default()
    }

    fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
        if let Some(vfs) = self.embedded(path) {
            return vfs.read(path).map(<[u8]>::to_vec);
        }

        let bytes = Self::host().read(path)?;

        if let Some(log) = &self.log {
            log.file(path);
        }

        Ok(bytes)
    }

    fn read_to_string(&self, path: &Path) -> io::Result<String> {
        if let Some(vfs) = self.embedded(path) {
            return String::from_utf8(vfs.read(path)?.to_vec()).map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "stream did not contain valid UTF-8",
                )
            });
        }

        let text = Self::host().read_to_string(path)?;

        if let Some(log) = &self.log {
            log.file(path);
        }

        Ok(text)
    }

    fn metadata(&self, path: &Path) -> io::Result<FileMetadata> {
        match self.embedded(path) {
            Some(vfs) => metadata(vfs, path, true),
            None => Self::host().metadata(path),
        }
    }

    fn symlink_metadata(&self, path: &Path) -> io::Result<FileMetadata> {
        if let Some(vfs) = self.embedded(path) {
            return metadata(vfs, path, false);
        }

        let metadata = Self::host().symlink_metadata(path)?;

        if let Some(log) = &self.log
            && metadata.is_symlink()
        {
            log.symlink(path);
        }

        Ok(metadata)
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf, ResolveError> {
        if let Some(vfs) = self.embedded(path) {
            return Ok(vfs.read_link(path)?);
        }

        let target = Self::host().read_link(path)?;

        if let Some(log) = &self.log {
            log.symlink(path);
        }

        Ok(target)
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        if let Some(vfs) = self.embedded(path) {
            return vfs.canonicalize(path);
        }

        if let Some(log) = &self.log {
            record_links(log, path);
        }

        Self::host().canonicalize(path)
    }
}
