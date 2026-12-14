//! Whole-file reads and writes for `readFile`, `writeFile` and `appendFile`.

use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::Path,
};

use tuki_core::{
    bytes::{Bytes, with_bytes},
    op,
    values::{Ctx, IntoJs, Result, Uint8Array, Value},
};

use crate::path_ops::{FsError, FsResult, Outcome, Syscall};

/// Open options for numeric open flags, which JavaScript derives from Node's flag strings
/// with `fs.constants`.
#[cfg(unix)]
fn open_options(flags: i32, mode: u32) -> OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;

    let mut options = OpenOptions::new();

    match flags & libc::O_ACCMODE {
        libc::O_WRONLY => options.write(true),
        libc::O_RDWR => options.read(true).write(true),
        _ => options.read(true),
    };

    // The access mode is set above. The remaining bits, such as O_CREAT and O_APPEND,
    // pass to open(2) unchanged.
    options.custom_flags(flags & !libc::O_ACCMODE);
    options.mode(mode);
    options
}

#[cfg(windows)]
const CREAT: i32 = 0x0100;
#[cfg(windows)]
const EXCL: i32 = 0x0400;

/// Open options for libuv's Windows open flags (`UV_FS_O_*`).
#[cfg(windows)]
fn open_options(flags: i32, _mode: u32) -> OpenOptions {
    const WRONLY: i32 = 0x0001;
    const RDWR: i32 = 0x0002;
    const APPEND: i32 = 0x0008;
    const TRUNC: i32 = 0x0200;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;

    use std::os::windows::fs::OpenOptionsExt;

    let mut options = OpenOptions::new();

    // Like libuv, allow opening directories so that reading one fails with EISDIR.
    options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS);

    match flags & (WRONLY | RDWR) {
        WRONLY => options.write(true),
        RDWR => options.read(true).write(true),
        _ => options.read(true),
    };

    if flags & APPEND != 0 {
        options.append(true);
    }

    if flags & CREAT != 0 && flags & EXCL != 0 {
        options.create_new(true);
    } else if flags & CREAT != 0 {
        options.create(true);
    }

    if flags & TRUNC != 0 {
        options.truncate(true);
    }

    options
}

pub(crate) fn open(path: &Path, flags: i32, mode: u32) -> FsResult<File> {
    // Like libuv, report creating over a directory as EISDIR.
    #[cfg(windows)]
    if flags & CREAT != 0 && flags & EXCL == 0 && path.is_dir() {
        // ERROR_INVALID_FUNCTION is the Windows error that libuv names EISDIR.
        let error = std::io::Error::from_raw_os_error(1);

        return Err(FsError::new(error, "open", path));
    }

    open_options(flags, mode).open(path).syscall("open", path)
}

/// Writes `bytes` to a file opened with `flags`. Like Node, opening names the path and a
/// failed write does not.
fn write_file(path: &str, bytes: &[u8], flags: i32, mode: u32) -> FsResult<()> {
    let mut file = open(Path::new(path), flags, mode)?;

    file.write_all(bytes)
        .map_err(|error| FsError::without_path(error, "write"))
}

/// Reads a whole file. Reading a directory fails in `read`, as in Node.
fn read_file(path: &str, flags: i32) -> FsResult<Vec<u8>> {
    let mut file = open(Path::new(path), flags, 0o666)?;
    let mut bytes = Vec::new();

    file.read_to_end(&mut bytes)
        .map_err(|error| FsError::without_path(error, "read"))?;

    Ok(bytes)
}

fn join_error(error: tokio::task::JoinError) -> String {
    error.to_string()
}

#[op]
pub fn read_file_sync<'js>(ctx: Ctx<'js>, path: String, flags: i32) -> Result<Value<'js>> {
    match read_file(&path, flags) {
        Ok(bytes) => Bytes(bytes).into_js(ctx),
        Err(error) => Err(error.throw(ctx)),
    }
}

#[op]
pub async fn read_file_async(
    path: String,
    flags: i32,
) -> std::result::Result<Outcome<Bytes>, String> {
    tokio::task::spawn_blocking(move || Outcome(read_file(&path, flags).map(Bytes)))
        .await
        .map_err(join_error)
}

#[op]
pub fn write_file_sync<'js>(
    ctx: Ctx<'js>,
    path: String,
    bytes: Uint8Array<'js>,
    flags: i32,
    mode: u32,
) -> Result<()> {
    // SAFETY: The private wrapper snapshots shared inputs. Only Rust filesystem
    // work runs while the rooted bytes are borrowed.
    let result = unsafe { with_bytes(&bytes, |bytes| write_file(&path, bytes, flags, mode)) }?;

    result.map_err(|error| error.throw(ctx))
}

#[op]
pub async fn write_file_async(
    path: String,
    bytes: Bytes,
    flags: i32,
    mode: u32,
) -> std::result::Result<Outcome<()>, String> {
    tokio::task::spawn_blocking(move || Outcome(write_file(&path, &bytes.0, flags, mode)))
        .await
        .map_err(join_error)
}
