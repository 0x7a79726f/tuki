//! Directory streams for `fs.opendir()` and `fs.Dir`, which read entries in batches
//! instead of listing the whole directory like `readdir()`.

use std::{
    fs::{self, ReadDir},
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use tuki_core::{
    op, ops,
    values::{Ctx, IntoJs, NativeObject, Promise, Result, Value},
};

use crate::path_ops::{DIRENT_UNKNOWN, Entry, FsError, FsResult, Outcome, Syscall, dirent_type};

/// An open directory. Reads run on the blocking pool, so the stream sits behind a
/// mutex. Closing drops it, and later reads see `None`.
pub struct DirHandle {
    stream: Arc<Mutex<Option<ReadDir>>>,
    path: PathBuf,
}

/// The result of opening a directory, converted to a handle on the JavaScript thread.
pub struct OpenedDir {
    stream: ReadDir,
    path: PathBuf,
}

impl<'js> IntoJs<'js> for OpenedDir {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let handle = DirHandle {
            stream: Arc::new(Mutex::new(Some(self.stream))),
            path: self.path,
        };

        Ok(NativeObject::new(ctx, handle)?.as_value())
    }
}

fn open(path: &Path) -> io::Result<OpenedDir> {
    let stream = fs::read_dir(path);

    // libuv's Windows opendir reports UV_ENOTDIR for a non-directory, while
    // FindFirstFileW fails with codes libuv otherwise translates to ENOENT.
    #[cfg(windows)]
    let stream = stream.map_err(|error| {
        if fs::metadata(path).is_ok_and(|metadata| !metadata.is_dir()) {
            io::Error::from(io::ErrorKind::NotADirectory)
        } else {
            error
        }
    });

    Ok(OpenedDir {
        stream: stream?,
        path: path.to_path_buf(),
    })
}

/// Read up to `count` entries as alternating names and `UV_DIRENT_*` types. `None`
/// means the stream is exhausted or closed.
fn read(
    stream: &Mutex<Option<ReadDir>>,
    path: &Path,
    count: usize,
) -> FsResult<Option<Vec<Entry>>> {
    let mut guard = stream
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(entries) = guard.as_mut() else {
        return Ok(None);
    };
    let mut found = Vec::with_capacity(count.min(1024) * 2);

    for entry in entries.by_ref().take(count) {
        let entry = entry.syscall("scandir", path)?;
        let kind = entry.file_type().map_or(DIRENT_UNKNOWN, dirent_type);

        found.push(Entry::Name(
            entry.file_name().to_string_lossy().into_owned(),
        ));
        found.push(Entry::Type(kind));
    }

    Ok((!found.is_empty()).then_some(found))
}

fn close(stream: &Mutex<Option<ReadDir>>) {
    stream
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
}

/// Node's synchronous `opendirSync()` reports failures without the path.
#[op]
pub fn dir_open_sync<'js>(ctx: Ctx<'js>, path: String) -> Result<Value<'js>> {
    match open(Path::new(&path)) {
        Ok(opened) => opened.into_js(ctx),
        Err(error) => Err(FsError::without_path(error, "opendir").throw(ctx)),
    }
}

#[op]
pub async fn dir_open_async(path: String) -> std::result::Result<Outcome<OpenedDir>, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&path);

        Outcome(open(path).syscall("opendir", path))
    })
    .await
    .map_err(|error| error.to_string())
}

fn stream_of(
    handle: &NativeObject<'_, DirHandle>,
) -> Result<(Arc<Mutex<Option<ReadDir>>>, PathBuf)> {
    let handle = handle.borrow()?;

    Ok((handle.stream.clone(), handle.path.clone()))
}

#[op]
pub fn dir_read_sync<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, DirHandle>,
    count: u32,
) -> Result<Value<'js>> {
    let (stream, path) = stream_of(&handle)?;

    Outcome(read(&stream, &path, count as usize)).into_js(ctx)
}

#[op]
pub fn dir_read_async<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, DirHandle>,
    count: u32,
) -> Result<Promise<'js>> {
    let (stream, path) = stream_of(&handle)?;

    ops::spawn(ctx, async move {
        tokio::task::spawn_blocking(move || Outcome(read(&stream, &path, count as usize)))
            .await
            .map_err(|error| error.to_string())
    })
}

#[op]
pub fn dir_close(handle: NativeObject<'_, DirHandle>) -> Result<()> {
    let (stream, _) = stream_of(&handle)?;

    close(&stream);

    Ok(())
}
