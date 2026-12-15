use std::{
    ffi::CString,
    fs::{File, Metadata},
    io,
    os::{
        fd::{AsRawFd, FromRawFd, IntoRawFd, RawFd},
        unix::{
            ffi::OsStrExt,
            fs::{FileTypeExt, MetadataExt},
        },
    },
    path::Path,
    time::{Duration, Instant},
};

use super::{DirEntry, HostResult, OpenFlags, PollEvents, Stat, errno};
use crate::wasi::{
    abi::*,
    memory::{Buffer, GuestMemory},
};

/// The largest number of buffers one readv() or writev() call takes, as libuv clamps it.
const IOV_MAX: usize = 1024;

fn last_errno() -> Errno {
    errno(&io::Error::last_os_error())
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn code_errno(code: i32) -> Errno {
    errno(&io::Error::from_raw_os_error(code))
}

fn c_path(path: &Path) -> HostResult<CString> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| EINVAL)
}

/// Retry a system call that failed with `EINTR`, as libuv does.
fn retry(mut call: impl FnMut() -> isize) -> HostResult<usize> {
    loop {
        let result = call();
        if result >= 0 {
            return Ok(result as usize);
        }

        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(errno(&error));
        }
    }
}

// mode_t is u32 on Linux and u16 on macOS.
#[allow(clippy::unnecessary_cast)]
fn mode_filetype(mode: u32) -> Filetype {
    match mode & libc::S_IFMT as u32 {
        mode if mode == libc::S_IFREG as u32 => FILETYPE_REGULAR_FILE,
        mode if mode == libc::S_IFDIR as u32 => FILETYPE_DIRECTORY,
        mode if mode == libc::S_IFCHR as u32 => FILETYPE_CHARACTER_DEVICE,
        mode if mode == libc::S_IFLNK as u32 => FILETYPE_SYMBOLIC_LINK,
        // uvwasi reports FIFOs as stream sockets too.
        mode if mode == libc::S_IFSOCK as u32 || mode == libc::S_IFIFO as u32 => {
            FILETYPE_SOCKET_STREAM
        }
        mode if mode == libc::S_IFBLK as u32 => FILETYPE_BLOCK_DEVICE,
        _ => FILETYPE_UNKNOWN,
    }
}

fn timestamp(seconds: i64, nanoseconds: i64) -> u64 {
    (seconds as u64)
        .wrapping_mul(NANOS_PER_SEC)
        .wrapping_add(nanoseconds as u64)
}

// time_t and c_long are narrower than i64 on 32-bit targets.
#[allow(clippy::unnecessary_cast)]
fn timespec_nanos(time: &libc::timespec) -> u64 {
    timestamp(time.tv_sec as i64, time.tv_nsec as i64)
}

fn stat_of(metadata: &Metadata) -> Stat {
    Stat {
        dev: metadata.dev(),
        ino: metadata.ino(),
        filetype: mode_filetype(metadata.mode()),
        nlink: metadata.nlink(),
        size: metadata.size(),
        atim: timestamp(metadata.atime(), metadata.atime_nsec()),
        mtim: timestamp(metadata.mtime(), metadata.mtime_nsec()),
        ctim: timestamp(metadata.ctime(), metadata.ctime_nsec()),
    }
}

pub fn fstat(file: &File) -> HostResult<Stat> {
    super::host_error(file.metadata()).map(|metadata| stat_of(&metadata))
}

pub fn lstat(path: &Path) -> HostResult<Stat> {
    super::host_error(std::fs::symlink_metadata(path)).map(|metadata| stat_of(&metadata))
}

fn is_datagram_socket(fd: RawFd) -> bool {
    let mut kind: libc::c_int = 0;
    let mut length = size_of::<libc::c_int>() as libc::socklen_t;
    // SAFETY: The buffer and its length describe a valid c_int.
    let result = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_TYPE,
            (&raw mut kind).cast(),
            &mut length,
        )
    };

    result == 0 && kind == libc::SOCK_DGRAM
}

/// The WASI file type of a descriptor, as uvwasi__get_filetype_by_fd() finds it.
pub fn filetype(file: &File) -> HostResult<Filetype> {
    let filetype = fstat(file)?.filetype;
    if filetype == FILETYPE_SOCKET_STREAM && is_datagram_socket(file.as_raw_fd()) {
        return Ok(FILETYPE_SOCKET_DGRAM);
    }

    Ok(filetype)
}

pub fn is_tty(file: &File) -> bool {
    // SAFETY: isatty() only inspects the descriptor.
    unsafe { libc::isatty(file.as_raw_fd()) == 1 }
}

pub fn open(path: &Path, flags: &OpenFlags) -> HostResult<File> {
    let mut mode = match (flags.read, flags.write) {
        (true, true) => libc::O_RDWR,
        (false, true) => libc::O_WRONLY,
        _ => libc::O_RDONLY,
    };
    let options = [
        (flags.create, libc::O_CREAT),
        (flags.directory, libc::O_DIRECTORY),
        (flags.exclusive, libc::O_EXCL),
        (flags.truncate, libc::O_TRUNC),
        (flags.append, libc::O_APPEND),
        (flags.dsync, libc::O_DSYNC),
        (flags.nonblock, libc::O_NONBLOCK),
        (flags.rsync, rsync_flag()),
        (flags.sync, libc::O_SYNC),
    ];
    for (enabled, flag) in options {
        if enabled {
            mode |= flag;
        }
    }

    open_raw(path, mode)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn rsync_flag() -> libc::c_int {
    libc::O_RSYNC
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn rsync_flag() -> libc::c_int {
    libc::O_SYNC
}

fn open_raw(path: &Path, mode: libc::c_int) -> HostResult<File> {
    let path = c_path(path)?;
    let fd = retry(|| unsafe {
        libc::open(path.as_ptr(), mode | libc::O_CLOEXEC, 0o666 as libc::c_uint) as isize
    })?;

    // SAFETY: open() returned a new descriptor that nothing else owns.
    Ok(unsafe { File::from_raw_fd(fd as RawFd) })
}

/// Open a preopened directory as uvwasi_init() does, read only.
pub fn open_preopen(path: &Path) -> HostResult<File> {
    open_raw(path, libc::O_RDONLY)
}

pub fn close(file: File) -> HostResult<()> {
    // SAFETY: The descriptor is owned and closed exactly once.
    if unsafe { libc::close(file.into_raw_fd()) } != 0 {
        return Err(last_errno());
    }

    Ok(())
}

/// The raw `fcntl(F_GETFL)` value, which uvwasi reports as the WASI fdflags.
pub fn fdflags(file: &File) -> HostResult<u16> {
    // SAFETY: F_GETFL only reads the descriptor's flags.
    let flags = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETFL) };
    if flags < 0 {
        return Err(last_errno());
    }

    Ok(flags as u16)
}

pub const SET_FDFLAGS_SUPPORTED: bool = true;

pub fn set_fdflags(file: &File, flags: u16) -> HostResult<()> {
    let mut mapped = 0;
    let options = [
        (FDFLAG_APPEND, libc::O_APPEND),
        (FDFLAG_DSYNC, libc::O_DSYNC),
        (FDFLAG_NONBLOCK, libc::O_NONBLOCK),
        (FDFLAG_RSYNC, rsync_flag()),
        (FDFLAG_SYNC, libc::O_SYNC),
    ];
    for (flag, host) in options {
        if flags & flag == flag {
            mapped |= host;
        }
    }

    // SAFETY: F_SETFL only changes the descriptor's status flags.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFL, mapped) } < 0 {
        return Err(last_errno());
    }

    Ok(())
}

fn iovecs(memory: &GuestMemory, buffers: &[Buffer]) -> HostResult<Vec<libc::iovec>> {
    buffers
        .iter()
        .map(|buffer| {
            Ok(libc::iovec {
                iov_base: memory.pointer(*buffer)?.cast(),
                iov_len: buffer.len,
            })
        })
        .collect()
}

/// uv_fs_read(): one readv() call, or preads at `offset` until one returns less than
/// its buffer, as libuv's preadv() fallback does.
pub fn read(
    file: &File,
    memory: &GuestMemory,
    buffers: &[Buffer],
    offset: Option<u64>,
) -> HostResult<usize> {
    let fd = file.as_raw_fd();
    let Some(offset) = offset else {
        let vectors = iovecs(memory, buffers)?;
        let count = vectors.len().min(IOV_MAX) as i32;
        return retry(|| unsafe { libc::readv(fd, vectors.as_ptr(), count) });
    };

    let mut total = 0;
    for buffer in buffers {
        let pointer = memory.pointer(*buffer)?;
        let position = offset + total as u64;
        let result = retry(|| unsafe {
            libc::pread(fd, pointer.cast(), buffer.len, position as libc::off_t)
        });
        let count = match result {
            Ok(count) => count,
            Err(error) if total == 0 => return Err(error),
            Err(_) => break,
        };

        total += count;
        if count < buffer.len {
            break;
        }
    }

    Ok(total)
}

/// uv_fs_write(): writes until every buffer is written or a write fails, as libuv's
/// uv__fs_write_all() does for synchronous requests.
pub fn write(
    file: &File,
    memory: &GuestMemory,
    buffers: &[Buffer],
    offset: Option<u64>,
) -> HostResult<usize> {
    let fd = file.as_raw_fd();
    let mut vectors = iovecs(memory, buffers)?;
    let mut start = 0;
    let mut total = 0;

    while start < vectors.len() {
        let pending = &vectors[start..];
        let count = pending.len().min(IOV_MAX) as i32;
        let result = match offset {
            Some(offset) => {
                let position = (offset + total as u64) as libc::off_t;
                retry(|| unsafe { pwritev(fd, pending.as_ptr(), count, position) })
            }
            None => retry(|| unsafe { libc::writev(fd, pending.as_ptr(), count) }),
        };
        let written = match result {
            Ok(written) => written,
            Err(error) if total == 0 => return Err(error),
            Err(_) => break,
        };
        if written == 0 {
            break;
        }

        total += written;
        let mut left = written;
        while start < vectors.len() && left >= vectors[start].iov_len {
            left -= vectors[start].iov_len;
            start += 1;
        }
        if left > 0 {
            let partial = &mut vectors[start];
            partial.iov_base = unsafe { partial.iov_base.cast::<u8>().add(left).cast() };
            partial.iov_len -= left;
        }
    }

    Ok(total)
}

/// pwritev() is missing from older Apple systems, so write each buffer in turn there.
unsafe fn pwritev(
    fd: RawFd,
    vectors: *const libc::iovec,
    count: i32,
    offset: libc::off_t,
) -> isize {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        unsafe { libc::pwritev(fd, vectors, count, offset) }
    }
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    {
        let vectors = unsafe { std::slice::from_raw_parts(vectors, count as usize) };
        let mut total = 0isize;
        for vector in vectors {
            let written = unsafe {
                libc::pwrite(
                    fd,
                    vector.iov_base,
                    vector.iov_len,
                    offset + total as libc::off_t,
                )
            };
            if written < 0 {
                return if total == 0 { written } else { total };
            }

            total += written;
            if (written as usize) < vector.iov_len {
                break;
            }
        }

        total
    }
}

pub fn seek(file: &File, offset: i64, whence: u8) -> HostResult<u64> {
    let whence = match whence {
        WHENCE_CUR => libc::SEEK_CUR,
        WHENCE_END => libc::SEEK_END,
        WHENCE_SET => libc::SEEK_SET,
        _ => return Err(EINVAL),
    };

    // SAFETY: lseek() only moves the descriptor's offset.
    let position = unsafe { libc::lseek(file.as_raw_fd(), offset as libc::off_t, whence) };
    if position < 0 {
        return Err(last_errno());
    }

    Ok(position as u64)
}

/// posix_fadvise(), which uvwasi only calls where the system has it.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn advise(file: &File, offset: u64, len: u64, advice: u8) -> HostResult<()> {
    let advice = match advice {
        ADVICE_DONTNEED => libc::POSIX_FADV_DONTNEED,
        ADVICE_NOREUSE => libc::POSIX_FADV_NOREUSE,
        ADVICE_NORMAL => libc::POSIX_FADV_NORMAL,
        ADVICE_RANDOM => libc::POSIX_FADV_RANDOM,
        ADVICE_SEQUENTIAL => libc::POSIX_FADV_SEQUENTIAL,
        ADVICE_WILLNEED => libc::POSIX_FADV_WILLNEED,
        _ => return Err(EINVAL),
    };
    // SAFETY: posix_fadvise() only passes a hint about the descriptor.
    let result = unsafe {
        libc::posix_fadvise(
            file.as_raw_fd(),
            offset as libc::off_t,
            len as libc::off_t,
            advice,
        )
    };
    if result != 0 {
        return Err(code_errno(result));
    }

    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub fn advise(_file: &File, _offset: u64, _len: u64, _advice: u8) -> HostResult<()> {
    Ok(())
}

fn whole_seconds(seconds: u64) -> libc::timespec {
    libc::timespec {
        tv_sec: seconds as libc::time_t,
        tv_nsec: 0,
    }
}

/// uv_fs_futime() with whole seconds.
pub fn set_file_times(file: &File, atime: u64, mtime: u64) -> HostResult<()> {
    let times = [whole_seconds(atime), whole_seconds(mtime)];
    // SAFETY: The array holds the two timestamps futimens() reads.
    if unsafe { libc::futimens(file.as_raw_fd(), times.as_ptr()) } != 0 {
        return Err(last_errno());
    }

    Ok(())
}

/// uv_fs_lutime() with whole seconds, which changes a symbolic link itself.
pub fn set_path_times(path: &Path, atime: u64, mtime: u64) -> HostResult<()> {
    let path = c_path(path)?;
    let times = [whole_seconds(atime), whole_seconds(mtime)];
    // SAFETY: The path is NUL-terminated and the array holds two timestamps.
    let result = unsafe {
        libc::utimensat(
            libc::AT_FDCWD,
            path.as_ptr(),
            times.as_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if result != 0 {
        return Err(last_errno());
    }

    Ok(())
}

pub fn symlink(target: &[u8], path: &Path) -> HostResult<()> {
    let target = std::ffi::OsStr::from_bytes(target);
    super::host_error(std::os::unix::fs::symlink(target, path))
}

pub fn dirent_filetype(filetype: std::fs::FileType) -> Filetype {
    if filetype.is_file() {
        FILETYPE_REGULAR_FILE
    } else if filetype.is_dir() {
        FILETYPE_DIRECTORY
    } else if filetype.is_socket() {
        FILETYPE_SOCKET_STREAM
    } else if filetype.is_symlink() {
        FILETYPE_SYMBOLIC_LINK
    } else if filetype.is_char_device() {
        FILETYPE_CHARACTER_DEVICE
    } else if filetype.is_block_device() {
        FILETYPE_BLOCK_DEVICE
    } else {
        FILETYPE_UNKNOWN
    }
}

/// uv_fs_readdir() entries, which uvwasi only supports outside Windows and Android.
pub fn read_dir(path: &Path) -> HostResult<Vec<DirEntry>> {
    let entries = super::host_error(std::fs::read_dir(path))?;
    let mut result = Vec::new();

    for entry in entries {
        let entry = super::host_error(entry)?;
        let filetype = match entry.file_type() {
            Ok(filetype) => dirent_filetype(filetype),
            Err(_) => FILETYPE_UNKNOWN,
        };

        result.push(DirEntry {
            name: entry.file_name().as_bytes().to_vec(),
            filetype,
        });
    }

    Ok(result)
}

pub const READDIR_SUPPORTED: bool = !cfg!(target_os = "android");

/// The host signal of a WASI signal, as uvwasi__translate_to_uv_signal() maps it.
fn host_signal(signal: u8) -> Option<libc::c_int> {
    Some(match signal {
        6 => libc::SIGABRT,
        14 => libc::SIGALRM,
        7 => libc::SIGBUS,
        16 => libc::SIGCHLD,
        17 => libc::SIGCONT,
        8 => libc::SIGFPE,
        1 => libc::SIGHUP,
        4 => libc::SIGILL,
        2 => libc::SIGINT,
        9 => libc::SIGKILL,
        13 => libc::SIGPIPE,
        3 => libc::SIGQUIT,
        11 => libc::SIGSEGV,
        18 => libc::SIGSTOP,
        30 => libc::SIGSYS,
        15 => libc::SIGTERM,
        5 => libc::SIGTRAP,
        19 => libc::SIGTSTP,
        20 => libc::SIGTTIN,
        21 => libc::SIGTTOU,
        22 => libc::SIGURG,
        10 => libc::SIGUSR1,
        12 => libc::SIGUSR2,
        25 => libc::SIGVTALRM,
        23 => libc::SIGXCPU,
        24 => libc::SIGXFSZ,
        _ => return None,
    })
}

pub fn raise(signal: u8) -> HostResult<()> {
    let signal = host_signal(signal).ok_or(ENOSYS)?;
    // SAFETY: Sending a signal to this process has no memory effects here.
    if unsafe { libc::kill(libc::getpid(), signal) } != 0 {
        return Err(last_errno());
    }

    Ok(())
}

fn clock(id: libc::clockid_t) -> HostResult<u64> {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: The timespec is valid for writes.
    if unsafe { libc::clock_gettime(id, &mut time) } != 0 {
        return Err(last_errno());
    }

    Ok(timespec_nanos(&time))
}

/// uv_hrtime().
pub fn monotonic() -> HostResult<u64> {
    #[cfg(target_vendor = "apple")]
    {
        clock(libc::CLOCK_UPTIME_RAW)
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        clock(libc::CLOCK_MONOTONIC)
    }
}

fn rusage_time() -> HostResult<u64> {
    // SAFETY: getrusage() fills the zeroed structure.
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    if unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) } != 0 {
        return Err(last_errno());
    }

    let micros =
        |time: libc::timeval| (time.tv_sec as u64) * NANOS_PER_SEC + (time.tv_usec as u64) * 1000;
    Ok(micros(usage.ru_utime) + micros(usage.ru_stime))
}

pub fn process_cputime() -> HostResult<u64> {
    if cfg!(target_vendor = "apple") {
        return rusage_time();
    }

    clock(libc::CLOCK_PROCESS_CPUTIME_ID)
}

pub fn thread_cputime() -> HostResult<u64> {
    clock(libc::CLOCK_THREAD_CPUTIME_ID)
}

pub fn process_cputime_resolution() -> HostResult<u64> {
    if cfg!(target_vendor = "apple") {
        return Ok(1_000_000);
    }

    let mut resolution = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: The timespec is valid for writes.
    if unsafe { libc::clock_getres(libc::CLOCK_PROCESS_CPUTIME_ID, &mut resolution) } != 0 {
        return Ok(1_000_000);
    }

    Ok(timespec_nanos(&resolution))
}

/// uvwasi reports the thread's CPU time itself as the resolution of the thread clock,
/// except on Apple systems.
pub fn thread_cputime_resolution() -> HostResult<u64> {
    if cfg!(target_vendor = "apple") {
        return Ok(1_000_000);
    }

    thread_cputime()
}

/// Whether a descriptor can be polled, as uv_poll_init() checks it with the event loop's
/// backend. epoll refuses regular files and directories, among others.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn check_pollable(backend: RawFd, fd: RawFd) -> HostResult<()> {
    let mut event = libc::epoll_event {
        events: libc::EPOLLIN as u32,
        u64: 0,
    };
    // SAFETY: The event is valid; the descriptor is removed again right away.
    if unsafe { libc::epoll_ctl(backend, libc::EPOLL_CTL_ADD, fd, &mut event) } != 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::EEXIST) {
            return Ok(());
        }
        return Err(errno(&error));
    }
    unsafe { libc::epoll_ctl(backend, libc::EPOLL_CTL_DEL, fd, &mut event) };

    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn poll_backend() -> HostResult<File> {
    // SAFETY: epoll_create1() returns a new descriptor or fails.
    let fd = unsafe { libc::epoll_create1(libc::EPOLL_CLOEXEC) };
    if fd < 0 {
        return Err(last_errno());
    }

    Ok(unsafe { File::from_raw_fd(fd) })
}

#[cfg(any(
    target_vendor = "apple",
    target_os = "freebsd",
    target_os = "netbsd",
    target_os = "openbsd",
    target_os = "dragonfly"
))]
fn check_pollable(backend: RawFd, fd: RawFd) -> HostResult<()> {
    // SAFETY: A zeroed kevent is valid; the filter is removed again right away.
    let mut change: libc::kevent = unsafe { std::mem::zeroed() };
    change.ident = fd as _;
    change.filter = libc::EVFILT_READ;
    change.flags = libc::EV_ADD;
    let timeout = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    let added = unsafe { libc::kevent(backend, &change, 1, std::ptr::null_mut(), 0, &timeout) };
    if added != 0 {
        return Err(last_errno());
    }

    change.flags = libc::EV_DELETE;
    unsafe { libc::kevent(backend, &change, 1, std::ptr::null_mut(), 0, &timeout) };

    Ok(())
}

#[cfg(any(
    target_vendor = "apple",
    target_os = "freebsd",
    target_os = "netbsd",
    target_os = "openbsd",
    target_os = "dragonfly"
))]
fn poll_backend() -> HostResult<File> {
    // SAFETY: kqueue() returns a new descriptor or fails.
    let fd = unsafe { libc::kqueue() };
    if fd < 0 {
        return Err(last_errno());
    }

    Ok(unsafe { File::from_raw_fd(fd) })
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple",
    target_os = "freebsd",
    target_os = "netbsd",
    target_os = "openbsd",
    target_os = "dragonfly"
)))]
fn check_pollable(_backend: RawFd, _fd: RawFd) -> HostResult<()> {
    Ok(())
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple",
    target_os = "freebsd",
    target_os = "netbsd",
    target_os = "openbsd",
    target_os = "dragonfly"
)))]
fn poll_backend() -> HostResult<File> {
    super::host_error(File::open("/dev/null"))
}

/// A descriptor to wait on: whether it waits to read (or else to write).
pub struct PollRequest<'a> {
    pub file: &'a File,
    pub read: bool,
}

/// Check that every descriptor can be polled, as uv_poll_init() does before any wait.
pub fn check_poll(requests: &[PollRequest<'_>]) -> HostResult<()> {
    if requests.is_empty() {
        return Ok(());
    }

    let backend = poll_backend()?;
    for request in requests {
        check_pollable(backend.as_raw_fd(), request.file.as_raw_fd())?;
    }

    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "android"))]
const POLL_DISCONNECT: libc::c_short = libc::POLLRDHUP;
#[cfg(not(any(target_os = "linux", target_os = "android")))]
const POLL_DISCONNECT: libc::c_short = 0;

/// Wait until each descriptor reports an event once, or until `timeout` passes.
/// Like the libuv poll handles uvwasi starts, a descriptor stops being polled after its
/// first event.
pub fn poll(
    requests: &[PollRequest<'_>],
    timeout: Option<Duration>,
) -> HostResult<Vec<PollEvents>> {
    let mut events = vec![None; requests.len()];
    let deadline = timeout.map(|timeout| Instant::now() + timeout);

    loop {
        let pending: Vec<usize> = (0..requests.len())
            .filter(|index| events[*index].is_none())
            .collect();
        if pending.is_empty() {
            break;
        }

        let mut descriptors: Vec<libc::pollfd> = pending
            .iter()
            .map(|index| {
                let request = &requests[*index];
                let wanted = if request.read {
                    libc::POLLIN
                } else {
                    libc::POLLOUT
                };
                libc::pollfd {
                    fd: request.file.as_raw_fd(),
                    events: wanted | POLL_DISCONNECT,
                    revents: 0,
                }
            })
            .collect();

        let wait = match deadline {
            Some(deadline) => {
                let left = deadline.saturating_duration_since(Instant::now());
                left.as_millis().min(i32::MAX as u128) as i32
            }
            None => -1,
        };
        // SAFETY: The array holds `descriptors.len()` pollfd structures.
        let ready = unsafe {
            libc::poll(
                descriptors.as_mut_ptr(),
                descriptors.len() as libc::nfds_t,
                wait,
            )
        };
        if ready < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(errno(&error));
        }

        for (descriptor, index) in descriptors.iter().zip(&pending) {
            let revents = descriptor.revents;
            if revents == 0 {
                continue;
            }

            let hangup = revents & (libc::POLLHUP | POLL_DISCONNECT) != 0;
            events[*index] = Some(PollEvents {
                readable: revents & libc::POLLIN != 0 || (hangup && requests[*index].read),
                writable: revents & libc::POLLOUT != 0,
                disconnect: hangup,
                error: revents & (libc::POLLERR | libc::POLLNVAL) != 0,
            });
        }

        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            break;
        }
    }

    Ok(events
        .into_iter()
        .map(|event| event.unwrap_or_default())
        .collect())
}

/// Whether a descriptor fired during `poll()`.
pub fn fired(event: &PollEvents) -> bool {
    event.readable || event.writable || event.disconnect || event.error
}

pub fn sock_recv(file: &File, memory: &GuestMemory, buffer: Buffer) -> HostResult<usize> {
    let pointer = memory.pointer(buffer)?;
    let fd = file.as_raw_fd();

    retry(|| unsafe { libc::recv(fd, pointer.cast(), buffer.len, 0) })
}

pub fn sock_send(file: &File, memory: &GuestMemory, buffers: &[Buffer]) -> HostResult<usize> {
    let vectors = iovecs(memory, buffers)?;
    let count = vectors.len().min(IOV_MAX) as i32;
    let fd = file.as_raw_fd();

    retry(|| unsafe { libc::writev(fd, vectors.as_ptr(), count) })
}

pub fn sock_shutdown_write(file: &File) -> HostResult<()> {
    // SAFETY: shutdown() only changes the socket's state.
    if unsafe { libc::shutdown(file.as_raw_fd(), libc::SHUT_WR) } != 0 {
        return Err(last_errno());
    }

    Ok(())
}

/// Accept a connection, or fail with `EAGAIN` if `nonblocking` and none is waiting.
pub fn sock_accept(file: &File, nonblocking: bool) -> HostResult<File> {
    let fd = file.as_raw_fd();
    if nonblocking {
        let mut descriptor = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: The pollfd is valid and the call does not wait.
        let ready = unsafe { libc::poll(&mut descriptor, 1, 0) };
        if ready < 0 {
            return Err(last_errno());
        }
        if ready == 0 {
            return Err(EAGAIN);
        }
    }

    let accepted =
        retry(|| unsafe { libc::accept(fd, std::ptr::null_mut(), std::ptr::null_mut()) as isize })?;
    // SAFETY: accept() returned a new descriptor that nothing else owns.
    let accepted = unsafe { File::from_raw_fd(accepted as RawFd) };
    // SAFETY: FD_CLOEXEC only marks the new descriptor.
    unsafe { libc::fcntl(accepted.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };

    Ok(accepted)
}
