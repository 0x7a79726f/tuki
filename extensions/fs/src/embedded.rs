//! Filesystem operations on the files embedded in a standalone executable. They can be
//! read like other files, and every attempt to change them fails with EROFS.

use std::{
    io::{self, Write},
    path::Path,
    time::UNIX_EPOCH,
};

use tuki_core::vfs::{EntryKind, Metadata, Vfs};

use crate::path_ops::{
    ACCESS, CHMOD, CHOWN, COPYFILE, DIRENT_DIR, DIRENT_FILE, DIRENT_LINK, Entry, FsError, FsResult,
    LINK, LSTAT, MKDIR, MKDTEMP, Output, READDIR, READLINK, REALPATH, RENAME, RM, RMDIR, STAT,
    SYMLINK, Syscall, TRUNCATE, UNLINK,
};

/// `vfs` when `path` is below its root.
pub(crate) fn embedded<'a>(vfs: Option<&'a Vfs>, path: &Path) -> Option<&'a Vfs> {
    vfs.filter(|vfs| vfs.contains(path))
}

/// The values of Node's `Stats` constructor for an embedded entry. See
/// [`crate::path_ops::stats`] for the layout.
pub(crate) fn stats(metadata: &Metadata) -> Vec<f64> {
    let (seconds, nanoseconds) = metadata
        .modified
        .duration_since(UNIX_EPOCH)
        .map_or((0.0, 0.0), |time| {
            (time.as_secs() as f64, f64::from(time.subsec_nanos()))
        });

    vec![
        0.0,
        f64::from(metadata.mode()),
        1.0,
        0.0,
        0.0,
        0.0,
        4096.0,
        metadata.ino as f64,
        metadata.len as f64,
        metadata.len.div_ceil(512) as f64,
        seconds,
        nanoseconds,
        seconds,
        nanoseconds,
        seconds,
        nanoseconds,
        seconds,
        nanoseconds,
    ]
}

pub(crate) fn dirent_type(kind: EntryKind) -> u32 {
    match kind {
        EntryKind::File => DIRENT_FILE,
        EntryKind::Directory => DIRENT_DIR,
        EntryKind::Symlink => DIRENT_LINK,
    }
}

fn read_only() -> io::Error {
    tuki_core::vfs::read_only()
}

/// A write to an existing entry fails with EROFS. Like a read-only mount, a missing
/// entry is reported as missing first.
fn change(vfs: &Vfs, path: &Path, syscall: &'static str) -> FsResult<Output> {
    vfs.symlink_metadata(path).syscall(syscall, path)?;

    Err(FsError::new(read_only(), syscall, path))
}

/// Run a path operation that involves the embedded filesystem. Returns `None` when
/// neither path is below its root, and the host filesystem should handle it.
pub(crate) fn path_operation(
    vfs: Option<&Vfs>,
    operation: u32,
    path: &Path,
    dest: &Path,
    flags: u32,
    mode: u32,
) -> Option<FsResult<Output>> {
    let source = embedded(vfs, path);
    let target = embedded(vfs, dest);
    let with_dest =
        |error: io::Error, syscall| Err(FsError::new(error, syscall, path).with_dest(dest));

    let result = match (operation, source, target) {
        (RENAME, None, None) | (LINK, None, None) | (SYMLINK, _, None) | (COPYFILE, None, None) => {
            return None;
        }
        (RENAME, ..) => with_dest(read_only(), "rename"),
        (LINK, ..) => with_dest(read_only(), "link"),
        (SYMLINK, ..) => with_dest(read_only(), "symlink"),
        (COPYFILE, None, Some(_)) => with_dest(read_only(), "copyfile"),
        (COPYFILE, Some(vfs), _) => copy_out(vfs, path, dest, flags),
        (_, None, _) => return None,
        (STAT, Some(vfs), _) => vfs
            .metadata(path)
            .syscall("stat", path)
            .map(|metadata| Output::Stats(stats(&metadata))),
        (LSTAT, Some(vfs), _) => vfs
            .symlink_metadata(path)
            .syscall("lstat", path)
            .map(|metadata| Output::Stats(stats(&metadata))),
        (READDIR, Some(vfs), _) => vfs.read_dir(path).syscall("scandir", path).map(|found| {
            let mut entries = Vec::with_capacity(found.len() * 2);

            for entry in found {
                entries.push(Entry::Name(entry.name));
                entries.push(Entry::Type(dirent_type(entry.kind)));
            }

            Output::Entries(entries)
        }),
        (REALPATH, Some(vfs), _) => vfs
            .canonicalize(path)
            .syscall("realpath", path)
            .map(|path| Output::Text(path.to_string_lossy().into_owned())),
        (READLINK, Some(vfs), _) => vfs
            .read_link(path)
            .syscall("readlink", path)
            .map(|target| Output::Text(target.to_string_lossy().into_owned())),
        (ACCESS, Some(vfs), _) => access(vfs, path, mode),
        (MKDIR, Some(vfs), _) => match vfs.metadata(path) {
            // `mkdir -p` succeeds for an existing directory, also on a read-only mount.
            Ok(metadata) if metadata.is_dir() && flags & 1 != 0 => Ok(Output::Undefined),
            Ok(_) => Err(FsError::new(
                io::ErrorKind::AlreadyExists.into(),
                "mkdir",
                path,
            )),
            Err(_) => Err(FsError::new(read_only(), "mkdir", path)),
        },
        (MKDTEMP, Some(_), _) => Err(FsError::new(read_only(), "mkdtemp", path)),
        (RM, Some(vfs), _) => match vfs.symlink_metadata(path) {
            Err(error) if flags & 2 != 0 && error.kind() == io::ErrorKind::NotFound => {
                Ok(Output::Undefined)
            }
            Err(error) => Err(FsError::new(error, "rm", path)),
            Ok(_) => Err(FsError::new(read_only(), "rm", path)),
        },
        (UNLINK, Some(vfs), _) => change(vfs, path, "unlink"),
        (RMDIR, Some(vfs), _) => change(vfs, path, "rmdir"),
        (TRUNCATE, Some(vfs), _) => change(vfs, path, "open"),
        (CHMOD, Some(vfs), _) => change(vfs, path, "chmod"),
        (CHOWN, Some(vfs), _) => change(vfs, path, "chown"),
        (_, Some(_), _) => Err(FsError::new(io::ErrorKind::InvalidInput.into(), "fs", path)),
    };

    Some(result)
}

fn access(vfs: &Vfs, path: &Path, mode: u32) -> FsResult<Output> {
    const W_OK: u32 = 2;
    const X_OK: u32 = 1;

    let metadata = vfs.metadata(path).syscall("access", path)?;

    if mode & W_OK != 0 {
        return Err(FsError::new(read_only(), "access", path));
    }

    if mode & X_OK != 0 && metadata.mode() & 0o111 == 0 {
        return Err(FsError::new(
            io::ErrorKind::PermissionDenied.into(),
            "access",
            path,
        ));
    }

    Ok(Output::Undefined)
}

/// Copy an embedded file to the host. Flag 1 is `COPYFILE_EXCL`.
fn copy_out(vfs: &Vfs, path: &Path, dest: &Path, flags: u32) -> FsResult<Output> {
    let failed = |error: io::Error| FsError::new(error, "copyfile", path).with_dest(dest);
    let bytes = vfs.read(path).map_err(failed)?;
    let mut options = std::fs::OpenOptions::new();

    options.write(true);

    if flags & 1 != 0 {
        options.create_new(true);
    } else {
        options.create(true).truncate(true);
    }

    options
        .open(dest)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(failed)?;

    Ok(Output::Undefined)
}

/// Whether numeric open `flags` ask for more than reading.
pub(crate) fn writes(flags: i32) -> bool {
    #[cfg(unix)]
    {
        flags & libc::O_ACCMODE != libc::O_RDONLY
            || flags & (libc::O_CREAT | libc::O_TRUNC | libc::O_APPEND) != 0
    }

    #[cfg(windows)]
    {
        // libuv's UV_FS_O_WRONLY, O_RDWR, O_APPEND, O_CREAT and O_TRUNC.
        flags & (0x0001 | 0x0002 | 0x0008 | 0x0100 | 0x0200) != 0
    }

    #[cfg(not(any(unix, windows)))]
    {
        flags != 0
    }
}

/// Read a whole embedded file, as `readFile` does.
pub(crate) fn read_file(vfs: &Vfs, path: &Path, flags: i32) -> FsResult<Vec<u8>> {
    if writes(flags) {
        vfs.symlink_metadata(path).syscall("open", path)?;

        return Err(FsError::new(read_only(), "open", path));
    }

    match vfs.read(path) {
        Ok(bytes) => Ok(bytes.to_vec()),
        // Like Node, opening a directory succeeds and reading it fails.
        Err(error) if error.kind() == io::ErrorKind::IsADirectory => {
            Err(FsError::without_path(error, "read"))
        }
        Err(error) => Err(FsError::new(error, "open", path)),
    }
}
