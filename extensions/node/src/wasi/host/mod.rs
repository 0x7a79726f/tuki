//! Host file system, clock and process operations for the WASI syscalls, with the results
//! uvwasi gets from libuv.

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
pub use unix::*;
#[cfg(windows)]
pub use windows::*;

use std::{
    io,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use super::abi::*;

pub type HostResult<T> = Result<T, Errno>;

/// The WASI error of a host error, as uvwasi__translate_uv_error() maps libuv's errors.
/// Errors that WASI has no number for become `ENOSYS`.
pub fn errno(error: &io::Error) -> Errno {
    match crate::uv::translate(error).code {
        "E2BIG" => E2BIG,
        "EACCES" => EACCES,
        "EADDRINUSE" => EADDRINUSE,
        "EADDRNOTAVAIL" => EADDRNOTAVAIL,
        "EAFNOSUPPORT" => EAFNOSUPPORT,
        "EAGAIN" => EAGAIN,
        "EALREADY" => EALREADY,
        "EBADF" => EBADF,
        "EBUSY" => EBUSY,
        "ECANCELED" => ECANCELED,
        "ECONNABORTED" => ECONNABORTED,
        "ECONNREFUSED" => ECONNREFUSED,
        "ECONNRESET" => ECONNRESET,
        "EDESTADDRREQ" => EDESTADDRREQ,
        "EEXIST" => EEXIST,
        "EFAULT" => EFAULT,
        "EFBIG" => EFBIG,
        "EHOSTUNREACH" => EHOSTUNREACH,
        "EINTR" => EINTR,
        "EINVAL" => EINVAL,
        "EIO" => EIO,
        "EISCONN" => EISCONN,
        "EISDIR" => EISDIR,
        "ELOOP" => ELOOP,
        "EMFILE" => EMFILE,
        "EMLINK" => EMLINK,
        "EMSGSIZE" => EMSGSIZE,
        "ENAMETOOLONG" => ENAMETOOLONG,
        "ENETDOWN" => ENETDOWN,
        "ENETUNREACH" => ENETUNREACH,
        "ENFILE" => ENFILE,
        "ENOBUFS" => ENOBUFS,
        "ENODEV" => ENODEV,
        "ENOENT" => ENOENT,
        "ENOMEM" => ENOMEM,
        "ENOPROTOOPT" => ENOPROTOOPT,
        "ENOSPC" => ENOSPC,
        "ENOSYS" => ENOSYS,
        "ENOTCONN" => ENOTCONN,
        "ENOTDIR" => ENOTDIR,
        "ENOTEMPTY" => ENOTEMPTY,
        "ENOTSOCK" => ENOTSOCK,
        "ENOTSUP" => ENOTSUP,
        "ENXIO" => ENXIO,
        "EPERM" => EPERM,
        "EPIPE" => EPIPE,
        "EPROTO" => EPROTO,
        "EPROTONOSUPPORT" => EPROTONOSUPPORT,
        "EPROTOTYPE" => EPROTOTYPE,
        "ERANGE" => ERANGE,
        "EROFS" => EROFS,
        "ESPIPE" => ESPIPE,
        "ESRCH" => ESRCH,
        "ETIMEDOUT" => ETIMEDOUT,
        "ETXTBSY" => ETXTBSY,
        "EXDEV" => EXDEV,
        _ => ENOSYS,
    }
}

pub fn host_error<T>(result: io::Result<T>) -> HostResult<T> {
    result.map_err(|error| errno(&error))
}

/// The fields of a WASI `filestat`.
#[derive(Default)]
pub struct Stat {
    pub dev: u64,
    pub ino: u64,
    pub filetype: Filetype,
    pub nlink: u64,
    pub size: u64,
    pub atim: u64,
    pub mtim: u64,
    pub ctim: u64,
}

/// The `open()` flags uvwasi_path_open() derives from the WASI arguments.
#[derive(Default)]
pub struct OpenFlags {
    pub read: bool,
    pub write: bool,
    pub create: bool,
    pub directory: bool,
    pub exclusive: bool,
    pub truncate: bool,
    pub append: bool,
    pub dsync: bool,
    pub nonblock: bool,
    pub rsync: bool,
    pub sync: bool,
}

/// A directory entry as uv_fs_readdir() reports it.
pub struct DirEntry {
    pub name: Vec<u8>,
    pub filetype: Filetype,
}

/// What a polled descriptor reported, as a libuv poll callback receives it.
#[derive(Clone, Copy, Default)]
pub struct PollEvents {
    pub readable: bool,
    pub writable: bool,
    pub disconnect: bool,
    pub error: bool,
}

/// The wall clock with the microsecond resolution of uv_gettimeofday().
pub fn realtime() -> HostResult<u64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| EINVAL)?;

    Ok(elapsed.as_secs() * NANOS_PER_SEC + u64::from(elapsed.subsec_micros()) * 1000)
}

/// A WASI path as a host path. Guest paths are bytes; Windows paths must be Unicode.
pub fn host_path(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(bytes))
    }
    #[cfg(windows)]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// The WASI form of a host path.
pub fn path_bytes(path: &std::path::Path) -> Vec<u8> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        path.as_os_str().as_bytes().to_vec()
    }
    #[cfg(windows)]
    {
        path.to_string_lossy().into_owned().into_bytes()
    }
}

/// uvwasi's fd_allocate() fallback, which it uses on every platform: grow the file with
/// ftruncate() when it is shorter than `offset + len`.
pub fn allocate(file: &std::fs::File, offset: u64, len: u64) -> HostResult<()> {
    let size = fstat(file)?.size;
    let end = offset.wrapping_add(len);
    if size < end {
        set_size(file, end)?;
    }

    Ok(())
}

pub fn set_size(file: &std::fs::File, size: u64) -> HostResult<()> {
    if size > i64::MAX as u64 {
        return Err(EINVAL);
    }

    host_error(file.set_len(size))
}

pub fn datasync(file: &std::fs::File) -> HostResult<()> {
    host_error(file.sync_data())
}

pub fn sync(file: &std::fs::File) -> HostResult<()> {
    host_error(file.sync_all())
}

pub fn create_directory(path: &std::path::Path) -> HostResult<()> {
    // The standard library creates directories with mode 0777, as uvwasi does.
    host_error(std::fs::create_dir(path))
}

pub fn remove_directory(path: &std::path::Path) -> HostResult<()> {
    host_error(std::fs::remove_dir(path))
}

pub fn unlink(path: &std::path::Path) -> HostResult<()> {
    host_error(std::fs::remove_file(path))
}

pub fn rename(from: &std::path::Path, to: &std::path::Path) -> HostResult<()> {
    host_error(std::fs::rename(from, to))
}

pub fn link(from: &std::path::Path, to: &std::path::Path) -> HostResult<()> {
    host_error(std::fs::hard_link(from, to))
}

pub fn readlink(path: &std::path::Path) -> HostResult<Vec<u8>> {
    host_error(std::fs::read_link(path)).map(|target| path_bytes(&target))
}

/// The target of a symbolic link while resolving a path, or `None` if the path does not
/// exist or is not a link. Both mean that there is nothing to follow.
pub fn follow_link(path: &std::path::Path) -> HostResult<Option<Vec<u8>>> {
    let error = match std::fs::read_link(path) {
        Ok(target) => return Ok(Some(path_bytes(&target))),
        Err(error) => errno(&error),
    };
    if error == EINVAL || error == ENOENT {
        return Ok(None);
    }

    // libuv cannot name every Windows error that reading a non-link gives, so uvwasi
    // stats the path instead. A path that exists is then not a link.
    if cfg!(windows) && error == ENOSYS {
        return match std::fs::metadata(path) {
            Ok(_) => Ok(None),
            Err(error) => match errno(&error) {
                EINVAL | ENOENT => Ok(None),
                error => Err(error),
            },
        };
    }

    Err(error)
}

/// uv_fs_realpath(), without the `\\?\` prefix Windows gives canonical paths.
pub fn realpath(path: &std::path::Path) -> HostResult<Vec<u8>> {
    let resolved = path_bytes(&host_error(std::fs::canonicalize(path))?);
    if cfg!(windows) {
        if let Some(rest) = resolved.strip_prefix(br"\\?\UNC\") {
            return Ok([br"\\".as_slice(), rest].concat());
        }
        if let Some(rest) = resolved.strip_prefix(br"\\?\") {
            return Ok(rest.to_vec());
        }
    }

    Ok(resolved)
}
