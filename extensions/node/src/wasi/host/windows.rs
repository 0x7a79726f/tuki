use std::{
    fs::{File, FileTimes, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    os::windows::{
        fs::{FileExt, OpenOptionsExt},
        io::{AsRawHandle, IntoRawHandle},
    },
    path::Path,
    time::{Duration, UNIX_EPOCH},
};

use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE},
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_BASIC_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_WRITE_THROUGH,
        FILE_READ_ATTRIBUTES, FILE_TYPE_CHAR, FILE_TYPE_PIPE, FILE_WRITE_ATTRIBUTES, FileBasicInfo,
        GetFileInformationByHandle, GetFileInformationByHandleEx, GetFileType,
    },
    System::{
        Console::GetConsoleMode,
        Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
        Threading::{
            GetCurrentProcess, GetCurrentThread, GetProcessTimes, GetThreadTimes, TerminateProcess,
        },
    },
};

use super::{DirEntry, HostResult, OpenFlags, PollEvents, Stat, errno, host_error};
use crate::wasi::{
    abi::*,
    memory::{Buffer, GuestMemory},
};

/// The difference between the Windows epoch (1601) and the Unix epoch, in 100 ns units.
const EPOCH_DIFFERENCE: i64 = 116_444_736_000_000_000;

/// Win32 reports seeks before the start of a file with ERROR_NEGATIVE_SEEK.
const ERROR_NEGATIVE_SEEK: i32 = 131;

fn last_errno() -> Errno {
    errno(&io::Error::last_os_error())
}

fn handle(file: &File) -> HANDLE {
    file.as_raw_handle()
}

fn filetime_nanos(time: i64) -> u64 {
    (time - EPOCH_DIFFERENCE).wrapping_mul(100) as u64
}

/// fs__stat_handle() in libuv: character devices and pipes have no file information.
fn stat_handle(file: &File) -> HostResult<Stat> {
    // SAFETY: The handle is open for the duration of the call.
    let kind = unsafe { GetFileType(handle(file)) };
    if kind == FILE_TYPE_CHAR || kind == FILE_TYPE_PIPE {
        let filetype = if kind == FILE_TYPE_CHAR {
            FILETYPE_CHARACTER_DEVICE
        } else {
            FILETYPE_SOCKET_STREAM
        };
        return Ok(Stat {
            filetype,
            nlink: 1,
            ..Stat::default()
        });
    }

    // SAFETY: Both structures are plain data that the calls fill in.
    let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(handle(file), &mut information) } == 0 {
        return Err(last_errno());
    }
    let mut basic: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    let filled = unsafe {
        GetFileInformationByHandleEx(
            handle(file),
            FileBasicInfo,
            (&raw mut basic).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if filled == 0 {
        return Err(last_errno());
    }

    let filetype = if information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        FILETYPE_DIRECTORY
    } else {
        FILETYPE_REGULAR_FILE
    };
    Ok(Stat {
        dev: u64::from(information.dwVolumeSerialNumber),
        ino: u64::from(information.nFileIndexHigh) << 32 | u64::from(information.nFileIndexLow),
        filetype,
        nlink: u64::from(information.nNumberOfLinks),
        size: u64::from(information.nFileSizeHigh) << 32 | u64::from(information.nFileSizeLow),
        atim: filetime_nanos(basic.LastAccessTime),
        mtim: filetime_nanos(basic.LastWriteTime),
        ctim: filetime_nanos(basic.ChangeTime),
    })
}

pub fn fstat(file: &File) -> HostResult<Stat> {
    stat_handle(file)
}

fn open_metadata(path: &Path, access: u32) -> HostResult<File> {
    host_error(
        OpenOptions::new()
            .access_mode(access)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path),
    )
}

pub fn lstat(path: &Path) -> HostResult<Stat> {
    let file = open_metadata(path, FILE_READ_ATTRIBUTES)?;
    let mut stat = stat_handle(&file)?;
    if host_error(std::fs::symlink_metadata(path))?
        .file_type()
        .is_symlink()
    {
        stat.filetype = FILETYPE_SYMBOLIC_LINK;
    }

    Ok(stat)
}

pub fn filetype(file: &File) -> HostResult<Filetype> {
    Ok(stat_handle(file)?.filetype)
}

pub fn is_tty(file: &File) -> bool {
    let mut mode = 0;
    // SAFETY: GetConsoleMode() only writes the mode.
    unsafe { GetConsoleMode(handle(file), &mut mode) != 0 }
}

/// uv_fs_open() on Windows. Directories need backup semantics, which libuv always asks
/// for, and libuv has no `O_DIRECTORY`, `O_NONBLOCK` or `O_RSYNC` there.
pub fn open(path: &Path, flags: &OpenFlags) -> HostResult<File> {
    let mut options = OpenOptions::new();
    let mut custom = FILE_FLAG_BACKUP_SEMANTICS;
    if flags.dsync || flags.sync {
        custom |= FILE_FLAG_WRITE_THROUGH;
    }

    options
        .read(flags.read || !flags.write)
        .write(flags.write && !flags.append)
        .append(flags.append)
        .truncate(flags.truncate)
        .custom_flags(custom);
    if flags.create && flags.exclusive {
        options.create_new(true);
    } else if flags.create {
        options.create(true);
    }

    host_error(options.open(path))
}

pub fn open_preopen(path: &Path) -> HostResult<File> {
    host_error(
        OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path),
    )
}

pub fn close(file: File) -> HostResult<()> {
    // SAFETY: The handle is owned and closed exactly once.
    if unsafe { CloseHandle(file.into_raw_handle()) } == 0 {
        return Err(last_errno());
    }

    Ok(())
}

/// uvwasi has no file status flags on Windows.
pub fn fdflags(_file: &File) -> HostResult<u16> {
    Ok(0)
}

pub const SET_FDFLAGS_SUPPORTED: bool = false;

pub fn set_fdflags(_file: &File, _flags: u16) -> HostResult<()> {
    Err(ENOSYS)
}

fn guest_slice(memory: &GuestMemory, buffer: Buffer) -> HostResult<&mut [u8]> {
    let pointer = memory.pointer(buffer)?;
    // SAFETY: The checked range is mapped guest memory, used only during this call.
    Ok(unsafe { std::slice::from_raw_parts_mut(pointer, buffer.len) })
}

/// fs__read() in libuv: buffers are read in turn until one is not filled. Reads and
/// writes at an offset leave the file position where it was.
pub fn read(
    mut file: &File,
    memory: &GuestMemory,
    buffers: &[Buffer],
    offset: Option<u64>,
) -> HostResult<usize> {
    let saved = match offset {
        Some(_) => Some(host_error(file.stream_position())?),
        None => None,
    };
    let mut total = 0;
    for buffer in buffers {
        let slice = guest_slice(memory, *buffer)?;
        let result = match offset {
            Some(offset) => file.seek_read(slice, offset + total as u64),
            None => file.read(slice),
        };
        let count = match result {
            Ok(count) => count,
            Err(error) if total == 0 => return Err(errno(&error)),
            Err(_) => break,
        };

        total += count;
        if count < buffer.len {
            break;
        }
    }

    if let Some(saved) = saved {
        host_error(file.seek(SeekFrom::Start(saved)))?;
    }

    Ok(total)
}

/// fs__write() in libuv, which writes every buffer in turn.
pub fn write(
    mut file: &File,
    memory: &GuestMemory,
    buffers: &[Buffer],
    offset: Option<u64>,
) -> HostResult<usize> {
    let saved = match offset {
        Some(_) => Some(host_error(file.stream_position())?),
        None => None,
    };
    let mut total = 0;
    for buffer in buffers {
        let slice = guest_slice(memory, *buffer)?;
        let result = match offset {
            Some(offset) => file.seek_write(slice, offset + total as u64),
            None => file.write(slice),
        };
        let count = match result {
            Ok(count) => count,
            Err(error) if total == 0 => return Err(errno(&error)),
            Err(_) => break,
        };

        total += count;
        if count < buffer.len {
            break;
        }
    }

    if let Some(saved) = saved {
        host_error(file.seek(SeekFrom::Start(saved)))?;
    }

    Ok(total)
}

pub fn seek(mut file: &File, offset: i64, whence: u8) -> HostResult<u64> {
    let position = match whence {
        WHENCE_CUR => SeekFrom::Current(offset),
        WHENCE_END => SeekFrom::End(offset),
        WHENCE_SET if offset < 0 => return Err(EINVAL),
        WHENCE_SET => SeekFrom::Start(offset as u64),
        _ => return Err(EINVAL),
    };

    file.seek(position).map_err(|error| {
        if error.raw_os_error() == Some(ERROR_NEGATIVE_SEEK) {
            EINVAL
        } else {
            errno(&error)
        }
    })
}

/// Windows has no posix_fadvise(), so uvwasi only validates the advice.
pub fn advise(_file: &File, _offset: u64, _len: u64, _advice: u8) -> HostResult<()> {
    Ok(())
}

fn whole_seconds(atime: u64, mtime: u64) -> FileTimes {
    FileTimes::new()
        .set_accessed(UNIX_EPOCH + Duration::from_secs(atime))
        .set_modified(UNIX_EPOCH + Duration::from_secs(mtime))
}

pub fn set_file_times(file: &File, atime: u64, mtime: u64) -> HostResult<()> {
    host_error(file.set_times(whole_seconds(atime, mtime)))
}

pub fn set_path_times(path: &Path, atime: u64, mtime: u64) -> HostResult<()> {
    let file = open_metadata(path, FILE_WRITE_ATTRIBUTES)?;
    host_error(file.set_times(whole_seconds(atime, mtime)))
}

/// uv_fs_symlink() without flags creates a file symbolic link.
pub fn symlink(target: &[u8], path: &Path) -> HostResult<()> {
    let target = String::from_utf8_lossy(target).into_owned();
    host_error(std::os::windows::fs::symlink_file(target, path))
}

pub fn dirent_filetype(filetype: std::fs::FileType) -> Filetype {
    if filetype.is_symlink() {
        FILETYPE_SYMBOLIC_LINK
    } else if filetype.is_dir() {
        FILETYPE_DIRECTORY
    } else if filetype.is_file() {
        FILETYPE_REGULAR_FILE
    } else {
        FILETYPE_UNKNOWN
    }
}

/// uvwasi does not implement fd_readdir() on Windows.
pub const READDIR_SUPPORTED: bool = false;

pub fn read_dir(_path: &Path) -> HostResult<Vec<DirEntry>> {
    Err(ENOSYS)
}

/// uv_kill() on Windows ends the process for SIGINT, SIGQUIT, SIGKILL and SIGTERM, and
/// supports no other signal.
pub fn raise(signal: u8) -> HostResult<()> {
    if !matches!(signal, 2 | 3 | 9 | 15) {
        return Err(ENOSYS);
    }

    // SAFETY: This ends the current process.
    if unsafe { TerminateProcess(GetCurrentProcess(), 1) } == 0 {
        return Err(last_errno());
    }

    Ok(())
}

/// uv_hrtime(), from the performance counter.
pub fn monotonic() -> HostResult<u64> {
    let mut frequency = 0;
    let mut counter = 0;
    // SAFETY: Both calls only write their integer.
    let read = unsafe {
        QueryPerformanceFrequency(&mut frequency) != 0 && QueryPerformanceCounter(&mut counter) != 0
    };
    if !read || frequency <= 0 {
        return Err(last_errno());
    }

    let nanos = (counter as u128 * u128::from(NANOS_PER_SEC)) / frequency as u128;
    Ok(nanos as u64)
}

fn filetime_units(time: FILETIME) -> u64 {
    u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime)
}

/// The kernel and user time of a process or thread, which Windows counts in 100 ns.
fn cpu_time(
    times: unsafe extern "system" fn(
        HANDLE,
        *mut FILETIME,
        *mut FILETIME,
        *mut FILETIME,
        *mut FILETIME,
    ) -> i32,
    target: HANDLE,
) -> HostResult<u64> {
    // SAFETY: FILETIME is plain data that the call fills in.
    let mut creation: FILETIME = unsafe { std::mem::zeroed() };
    let mut exit = creation;
    let mut kernel = creation;
    let mut user = creation;
    if unsafe { times(target, &mut creation, &mut exit, &mut kernel, &mut user) } == 0 {
        return Err(last_errno());
    }

    Ok(filetime_units(kernel) * 100 + filetime_units(user) * 100)
}

pub fn process_cputime() -> HostResult<u64> {
    cpu_time(GetProcessTimes, unsafe { GetCurrentProcess() })
}

pub fn thread_cputime() -> HostResult<u64> {
    cpu_time(GetThreadTimes, unsafe { GetCurrentThread() })
}

pub fn process_cputime_resolution() -> HostResult<u64> {
    Ok(100)
}

pub fn thread_cputime_resolution() -> HostResult<u64> {
    Ok(100)
}

pub struct PollRequest<'a> {
    pub file: &'a File,
    pub read: bool,
}

/// libuv only polls sockets on Windows, and uvwasi's descriptors are files there.
pub fn check_poll(requests: &[PollRequest<'_>]) -> HostResult<()> {
    if requests.is_empty() {
        Ok(())
    } else {
        Err(ENOTSOCK)
    }
}

pub fn poll(
    requests: &[PollRequest<'_>],
    timeout: Option<Duration>,
) -> HostResult<Vec<PollEvents>> {
    if requests.is_empty() {
        if let Some(timeout) = timeout {
            std::thread::sleep(timeout);
        }
    }

    Ok(vec![PollEvents::default(); requests.len()])
}

pub fn fired(event: &PollEvents) -> bool {
    event.readable || event.writable || event.disconnect || event.error
}

/// Stream "sockets" on Windows are pipes, which reads and writes work on.
pub fn sock_recv(file: &File, memory: &GuestMemory, buffer: Buffer) -> HostResult<usize> {
    read(file, memory, &[buffer], None)
}

pub fn sock_send(file: &File, memory: &GuestMemory, buffers: &[Buffer]) -> HostResult<usize> {
    write(file, memory, buffers, None)
}

pub fn sock_shutdown_write(_file: &File) -> HostResult<()> {
    Err(ENOTSOCK)
}

pub fn sock_accept(_file: &File, _nonblocking: bool) -> HostResult<File> {
    Err(ENOTSOCK)
}
