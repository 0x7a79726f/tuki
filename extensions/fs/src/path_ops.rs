use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};
use tuki_core::{bytes::Bytes, op};

fn error_code(error: &io::Error) -> &'static str {
    use io::ErrorKind::*;
    #[cfg(unix)]
    match error.raw_os_error() {
        Some(libc::EPERM) => return "EPERM",
        Some(libc::ELOOP) => return "ELOOP",
        Some(libc::ENOTEMPTY) => return "ENOTEMPTY",
        Some(libc::EXDEV) => return "EXDEV",
        Some(libc::ENOTDIR) => return "ENOTDIR",
        Some(libc::EISDIR) => return "EISDIR",
        Some(libc::EROFS) => return "EROFS",
        Some(libc::ENOSPC) => return "ENOSPC",
        Some(libc::ENAMETOOLONG) => return "ENAMETOOLONG",
        _ => {}
    }
    #[cfg(windows)]
    match error.raw_os_error() {
        Some(145) => return "ENOTEMPTY",
        Some(267) => return "ENOTDIR",
        Some(17) => return "EXDEV",
        _ => {}
    }
    match error.kind() {
        NotFound => "ENOENT",
        PermissionDenied => "EACCES",
        AlreadyExists => "EEXIST",
        InvalidInput | InvalidData => "EINVAL",
        IsADirectory => "EISDIR",
        NotADirectory => "ENOTDIR",
        DirectoryNotEmpty => "ENOTEMPTY",
        _ => "EIO",
    }
}

fn encode(result: io::Result<Value>) -> String {
    match result {
        Ok(value) => json!({"value": value}).to_string(),
        Err(error) => json!({
            "error": {
                "code": error_code(&error),
                "message": error.to_string(),
            }
        })
        .to_string(),
    }
}

fn millis(time: io::Result<SystemTime>) -> f64 {
    match time {
        Ok(time) => match time.duration_since(UNIX_EPOCH) {
            Ok(duration) => duration.as_secs_f64() * 1000.0,
            Err(error) => -error.duration().as_secs_f64() * 1000.0,
        },
        Err(_) => 0.0,
    }
}

fn kind(metadata: &Metadata) -> u32 {
    let ty = metadata.file_type();
    if ty.is_file() {
        return 1;
    }
    if ty.is_dir() {
        return 2;
    }
    if ty.is_symlink() {
        return 3;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        if ty.is_block_device() {
            return 4;
        }
        if ty.is_char_device() {
            return 5;
        }
        if ty.is_fifo() {
            return 6;
        }
        if ty.is_socket() {
            return 7;
        }
    }
    0
}

fn stats(metadata: Metadata) -> Value {
    let mut value = json!({
        "kind": kind(&metadata),
        "size": metadata.len(),
        "dev": 0,
        "ino": 0,
        "mode": if metadata.is_dir() { 0o40777 } else { 0o100666 },
        "nlink": 1,
        "uid": 0,
        "gid": 0,
        "rdev": 0,
        "blksize": 0,
        "blocks": 0,
        "atimeMs": millis(metadata.accessed()),
        "mtimeMs": millis(metadata.modified()),
        "ctimeMs": millis(metadata.modified()),
        "birthtimeMs": millis(metadata.created()),
    });
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        value["dev"] = json!(metadata.dev());
        value["ino"] = json!(metadata.ino());
        value["mode"] = json!(metadata.mode());
        value["nlink"] = json!(metadata.nlink());
        value["uid"] = json!(metadata.uid());
        value["gid"] = json!(metadata.gid());
        value["rdev"] = json!(metadata.rdev());
        value["blksize"] = json!(metadata.blksize());
        value["blocks"] = json!(metadata.blocks());
        value["ctimeMs"] =
            json!(metadata.ctime() as f64 * 1000.0 + metadata.ctime_nsec() as f64 / 1_000_000.0);
    }
    #[cfg(windows)]
    {
        if metadata.permissions().readonly() {
            value["mode"] = json!(if metadata.is_dir() { 0o40555 } else { 0o100444 });
        }
    }
    value
}

fn read_dir(root: &Path, recursive: bool) -> io::Result<Value> {
    let mut entries = Vec::new();
    let mut pending = vec![root.to_owned()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            let ty = entry.file_type()?;
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)?;
            entries.push(json!({
                "name": entry.file_name().to_string_lossy(),
                "path": directory.to_string_lossy(),
                "relative": path.strip_prefix(root).unwrap_or(&path).to_string_lossy(),
                "kind": kind(&metadata),
            }));
            if recursive && ty.is_dir() {
                pending.push(path);
            }
        }
    }
    Ok(json!(entries))
}

fn mkdir(path: &Path, recursive: bool, mode: u32) -> io::Result<Value> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut first = path.to_owned();
    if recursive {
        while let Some(parent) = first.parent() {
            if parent.as_os_str().is_empty() || parent.exists() {
                break;
            }
            first = parent.to_owned();
        }
    }
    let existed = path.is_dir();
    builder.create(path)?;
    Ok(if recursive && !existed {
        json!(first.to_string_lossy())
    } else {
        Value::Null
    })
}

fn remove(path: &Path, recursive: bool, force: bool) -> io::Result<()> {
    let result = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && recursive => fs::remove_dir_all(path),
        Ok(metadata) if metadata.is_dir() => Err(io::Error::from(io::ErrorKind::IsADirectory)),
        #[cfg(windows)]
        Ok(metadata)
            if {
                use std::os::windows::fs::FileTypeExt;
                metadata.file_type().is_symlink_dir()
            } =>
        {
            fs::remove_dir(path)
        }
        Ok(_) => fs::remove_file(path),
        Err(error) => Err(error),
    };
    match result {
        Err(error) if force && error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn access(path: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let path = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        // SAFETY: CString provides a valid NUL-terminated path for this call.
        if unsafe { libc::access(path.as_ptr(), mode as libc::c_int) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let metadata = fs::metadata(path)?;
        if mode & 2 != 0 && metadata.permissions().readonly() {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        Ok(())
    }
}

fn chmod(path: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
    }
    #[cfg(windows)]
    {
        let mut permissions = fs::metadata(path)?.permissions();
        permissions.set_readonly(mode & 0o200 == 0);
        fs::set_permissions(path, permissions)
    }
}

fn real_path(path: PathBuf) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(path) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{path}");
        }
        if let Some(path) = text.strip_prefix(r"\\?\") {
            return path.to_owned();
        }
    }
    text.into_owned()
}

fn copy_file(path: &Path, dest: &Path, exclusive: bool) -> io::Result<()> {
    if !exclusive {
        // Rust's copy can truncate the source when both paths identify the same file.
        let source = fs::metadata(path)?;
        if let Ok(target) = fs::metadata(dest) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if source.dev() == target.dev() && source.ino() == target.ino() {
                    return Ok(());
                }
            }
            #[cfg(windows)]
            {
                let _ = (&source, &target);
                if fs::canonicalize(path)? == fs::canonicalize(dest)? {
                    return Ok(());
                }
            }
        }
        fs::copy(path, dest)?;
        return Ok(());
    }
    let mut source = fs::File::open(path)?;
    let permissions = source.metadata()?.permissions();
    let mut target = OpenOptions::new().write(true).create_new(true).open(dest)?;
    let result =
        io::copy(&mut source, &mut target).and_then(|_| target.set_permissions(permissions));
    drop(target);
    if result.is_err() {
        let _ = fs::remove_file(dest);
    }
    result
}

fn execute(
    operation: &str,
    path: &Path,
    dest: &Path,
    flags: u32,
    mode: u32,
    length: u64,
) -> io::Result<Value> {
    match operation {
        "stat" => return fs::metadata(path).map(stats),
        "lstat" => return fs::symlink_metadata(path).map(stats),
        "readdir" => return read_dir(path, flags & 1 != 0),
        "mkdir" => return mkdir(path, flags & 1 != 0, mode),
        "realpath" => return fs::canonicalize(path).map(|path| json!(real_path(path))),
        "readlink" => return fs::read_link(path).map(|path| json!(path.to_string_lossy())),
        "mkdtemp" => {
            let parent = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."));
            let prefix = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
            let temp = tempfile::Builder::new()
                .prefix(prefix)
                .rand_bytes(6)
                .tempdir_in(parent)?;
            let created = temp.keep();
            return Ok(json!(created.to_string_lossy()));
        }
        "access" => access(path, mode)?,
        "rename" => fs::rename(path, dest)?,
        "copyfile" => copy_file(path, dest, flags & 1 != 0)?,
        "unlink" => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::FileTypeExt;
                if fs::symlink_metadata(path)?.file_type().is_symlink_dir() {
                    fs::remove_dir(path)?;
                } else {
                    fs::remove_file(path)?;
                }
            }
            #[cfg(not(windows))]
            fs::remove_file(path)?;
        }
        "rmdir" => fs::remove_dir(path)?,
        "rm" => remove(path, flags & 1 != 0, flags & 2 != 0)?,
        "truncate" => OpenOptions::new().write(true).open(path)?.set_len(length)?,
        "chmod" => chmod(path, mode)?,
        "link" => fs::hard_link(path, dest)?,
        "symlink" => {
            #[cfg(unix)]
            std::os::unix::fs::symlink(path, dest)?;
            #[cfg(windows)]
            if flags & 1 != 0 || (flags == 0 && path.is_dir()) {
                std::os::windows::fs::symlink_dir(path, dest)?;
            } else {
                std::os::windows::fs::symlink_file(path, dest)?;
            }
        }
        _ => return Err(io::Error::from(io::ErrorKind::InvalidInput)),
    }
    Ok(Value::Null)
}

#[op]
pub fn path_sync(
    operation: String,
    path: String,
    dest: String,
    flags: u32,
    mode: u32,
    length: u64,
) -> String {
    encode(execute(
        &operation,
        Path::new(&path),
        Path::new(&dest),
        flags,
        mode,
        length,
    ))
}

#[op]
pub async fn path_async(
    operation: String,
    path: String,
    dest: String,
    flags: u32,
    mode: u32,
    length: u64,
) -> std::result::Result<String, String> {
    tokio::task::spawn_blocking(move || {
        encode(execute(
            &operation,
            Path::new(&path),
            Path::new(&dest),
            flags,
            mode,
            length,
        ))
    })
    .await
    .map_err(|error| error.to_string())
}

fn append(path: &str, bytes: Bytes, flag: String, mode: u32) -> io::Result<Value> {
    let mut options = OpenOptions::new();
    match flag.as_str() {
        "a" | "a+" => {
            options.append(true).create(true);
        }
        "ax" | "ax+" | "xa" | "xa+" => {
            options.append(true).create_new(true);
        }
        "w" | "w+" => {
            options.write(true).truncate(true).create(true);
        }
        "wx" | "wx+" | "xw" | "xw+" => {
            options.write(true).create_new(true);
        }
        "r+" => {
            options.write(true);
        }
        _ => return Err(io::Error::from(io::ErrorKind::InvalidInput)),
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    options.open(path)?.write_all(&bytes.0)?;
    Ok(Value::Null)
}

#[op]
pub fn append_sync(path: String, bytes: Bytes, flag: String, mode: u32) -> String {
    encode(append(&path, bytes, flag, mode))
}

#[op]
pub async fn append_async(
    path: String,
    bytes: Bytes,
    flag: String,
    mode: u32,
) -> std::result::Result<String, String> {
    tokio::task::spawn_blocking(move || encode(append(&path, bytes, flag, mode)))
        .await
        .map_err(|error| error.to_string())
}
