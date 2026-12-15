//! WASI preview 1 constants, with the values of uvwasi's include/wasi_types.h.

pub type Errno = u16;

pub const ESUCCESS: Errno = 0;
pub const E2BIG: Errno = 1;
pub const EACCES: Errno = 2;
pub const EADDRINUSE: Errno = 3;
pub const EADDRNOTAVAIL: Errno = 4;
pub const EAFNOSUPPORT: Errno = 5;
pub const EAGAIN: Errno = 6;
pub const EALREADY: Errno = 7;
pub const EBADF: Errno = 8;
pub const EBUSY: Errno = 10;
pub const ECANCELED: Errno = 11;
pub const ECONNABORTED: Errno = 13;
pub const ECONNREFUSED: Errno = 14;
pub const ECONNRESET: Errno = 15;
pub const EDESTADDRREQ: Errno = 17;
pub const EEXIST: Errno = 20;
pub const EFAULT: Errno = 21;
pub const EFBIG: Errno = 22;
pub const EHOSTUNREACH: Errno = 23;
pub const EINTR: Errno = 27;
pub const EINVAL: Errno = 28;
pub const EIO: Errno = 29;
pub const EISCONN: Errno = 30;
pub const EISDIR: Errno = 31;
pub const ELOOP: Errno = 32;
pub const EMFILE: Errno = 33;
pub const EMLINK: Errno = 34;
pub const EMSGSIZE: Errno = 35;
pub const ENAMETOOLONG: Errno = 37;
pub const ENETDOWN: Errno = 38;
pub const ENETUNREACH: Errno = 40;
pub const ENFILE: Errno = 41;
pub const ENOBUFS: Errno = 42;
pub const ENODEV: Errno = 43;
pub const ENOENT: Errno = 44;
pub const ENOMEM: Errno = 48;
pub const ENOPROTOOPT: Errno = 50;
pub const ENOSPC: Errno = 51;
pub const ENOSYS: Errno = 52;
pub const ENOTCONN: Errno = 53;
pub const ENOTDIR: Errno = 54;
pub const ENOTEMPTY: Errno = 55;
pub const ENOTSOCK: Errno = 57;
pub const ENOTSUP: Errno = 58;
pub const ENXIO: Errno = 60;
pub const EOVERFLOW: Errno = 61;
pub const EPERM: Errno = 63;
pub const EPIPE: Errno = 64;
pub const EPROTO: Errno = 65;
pub const EPROTONOSUPPORT: Errno = 66;
pub const EPROTOTYPE: Errno = 67;
pub const ERANGE: Errno = 68;
pub const EROFS: Errno = 69;
pub const ESPIPE: Errno = 70;
pub const ESRCH: Errno = 71;
pub const ETIMEDOUT: Errno = 73;
pub const ETXTBSY: Errno = 74;
pub const EXDEV: Errno = 75;
pub const ENOTCAPABLE: Errno = 76;

pub type Rights = u64;

pub const RIGHT_FD_DATASYNC: Rights = 1 << 0;
pub const RIGHT_FD_READ: Rights = 1 << 1;
pub const RIGHT_FD_SEEK: Rights = 1 << 2;
pub const RIGHT_FD_FDSTAT_SET_FLAGS: Rights = 1 << 3;
pub const RIGHT_FD_SYNC: Rights = 1 << 4;
pub const RIGHT_FD_TELL: Rights = 1 << 5;
pub const RIGHT_FD_WRITE: Rights = 1 << 6;
pub const RIGHT_FD_ADVISE: Rights = 1 << 7;
pub const RIGHT_FD_ALLOCATE: Rights = 1 << 8;
pub const RIGHT_PATH_CREATE_DIRECTORY: Rights = 1 << 9;
pub const RIGHT_PATH_CREATE_FILE: Rights = 1 << 10;
pub const RIGHT_PATH_LINK_SOURCE: Rights = 1 << 11;
pub const RIGHT_PATH_LINK_TARGET: Rights = 1 << 12;
pub const RIGHT_PATH_OPEN: Rights = 1 << 13;
pub const RIGHT_FD_READDIR: Rights = 1 << 14;
pub const RIGHT_PATH_READLINK: Rights = 1 << 15;
pub const RIGHT_PATH_RENAME_SOURCE: Rights = 1 << 16;
pub const RIGHT_PATH_RENAME_TARGET: Rights = 1 << 17;
pub const RIGHT_PATH_FILESTAT_GET: Rights = 1 << 18;
pub const RIGHT_PATH_FILESTAT_SET_SIZE: Rights = 1 << 19;
pub const RIGHT_PATH_FILESTAT_SET_TIMES: Rights = 1 << 20;
pub const RIGHT_FD_FILESTAT_GET: Rights = 1 << 21;
pub const RIGHT_FD_FILESTAT_SET_SIZE: Rights = 1 << 22;
pub const RIGHT_FD_FILESTAT_SET_TIMES: Rights = 1 << 23;
pub const RIGHT_PATH_SYMLINK: Rights = 1 << 24;
pub const RIGHT_PATH_REMOVE_DIRECTORY: Rights = 1 << 25;
pub const RIGHT_PATH_UNLINK_FILE: Rights = 1 << 26;
pub const RIGHT_POLL_FD_READWRITE: Rights = 1 << 27;
pub const RIGHT_SOCK_SHUTDOWN: Rights = 1 << 28;
pub const RIGHT_SOCK_ACCEPT: Rights = 1 << 29;

/// Every right, as uvwasi's src/wasi_rights.h has it.
pub const RIGHTS_ALL: Rights = (1 << 30) - 1;

pub const RIGHTS_BLOCK_DEVICE_BASE: Rights = RIGHTS_ALL;
pub const RIGHTS_BLOCK_DEVICE_INHERITING: Rights = RIGHTS_ALL;
pub const RIGHTS_CHARACTER_DEVICE_BASE: Rights = RIGHTS_ALL;
pub const RIGHTS_CHARACTER_DEVICE_INHERITING: Rights = RIGHTS_ALL;

pub const RIGHTS_REGULAR_FILE_BASE: Rights = RIGHT_FD_DATASYNC
    | RIGHT_FD_READ
    | RIGHT_FD_SEEK
    | RIGHT_FD_FDSTAT_SET_FLAGS
    | RIGHT_FD_SYNC
    | RIGHT_FD_TELL
    | RIGHT_FD_WRITE
    | RIGHT_FD_ADVISE
    | RIGHT_FD_ALLOCATE
    | RIGHT_FD_FILESTAT_GET
    | RIGHT_FD_FILESTAT_SET_SIZE
    | RIGHT_FD_FILESTAT_SET_TIMES
    | RIGHT_POLL_FD_READWRITE;
pub const RIGHTS_REGULAR_FILE_INHERITING: Rights = 0;

pub const RIGHTS_DIRECTORY_BASE: Rights = RIGHT_FD_FDSTAT_SET_FLAGS
    | RIGHT_FD_SYNC
    | RIGHT_FD_ADVISE
    | RIGHT_PATH_CREATE_DIRECTORY
    | RIGHT_PATH_CREATE_FILE
    | RIGHT_PATH_LINK_SOURCE
    | RIGHT_PATH_LINK_TARGET
    | RIGHT_PATH_OPEN
    | RIGHT_FD_READDIR
    | RIGHT_PATH_READLINK
    | RIGHT_PATH_RENAME_SOURCE
    | RIGHT_PATH_RENAME_TARGET
    | RIGHT_PATH_FILESTAT_GET
    | RIGHT_PATH_FILESTAT_SET_SIZE
    | RIGHT_PATH_FILESTAT_SET_TIMES
    | RIGHT_FD_FILESTAT_GET
    | RIGHT_FD_FILESTAT_SET_TIMES
    | RIGHT_PATH_SYMLINK
    | RIGHT_PATH_UNLINK_FILE
    | RIGHT_PATH_REMOVE_DIRECTORY
    | RIGHT_POLL_FD_READWRITE;
pub const RIGHTS_DIRECTORY_INHERITING: Rights = RIGHTS_DIRECTORY_BASE | RIGHTS_REGULAR_FILE_BASE;

pub const RIGHTS_SOCKET_BASE: Rights = RIGHT_FD_READ
    | RIGHT_FD_FDSTAT_SET_FLAGS
    | RIGHT_FD_WRITE
    | RIGHT_FD_FILESTAT_GET
    | RIGHT_POLL_FD_READWRITE
    | RIGHT_SOCK_SHUTDOWN
    | RIGHT_SOCK_ACCEPT;
pub const RIGHTS_SOCKET_INHERITING: Rights = RIGHTS_ALL;

pub const RIGHTS_TTY_BASE: Rights = RIGHT_FD_READ
    | RIGHT_FD_FDSTAT_SET_FLAGS
    | RIGHT_FD_WRITE
    | RIGHT_FD_FILESTAT_GET
    | RIGHT_POLL_FD_READWRITE;
pub const RIGHTS_TTY_INHERITING: Rights = 0;

pub type Filetype = u8;

pub const FILETYPE_UNKNOWN: Filetype = 0;
pub const FILETYPE_BLOCK_DEVICE: Filetype = 1;
pub const FILETYPE_CHARACTER_DEVICE: Filetype = 2;
pub const FILETYPE_DIRECTORY: Filetype = 3;
pub const FILETYPE_REGULAR_FILE: Filetype = 4;
pub const FILETYPE_SOCKET_DGRAM: Filetype = 5;
pub const FILETYPE_SOCKET_STREAM: Filetype = 6;
pub const FILETYPE_SYMBOLIC_LINK: Filetype = 7;

pub const FDFLAG_APPEND: u16 = 1 << 0;
pub const FDFLAG_DSYNC: u16 = 1 << 1;
pub const FDFLAG_NONBLOCK: u16 = 1 << 2;
pub const FDFLAG_RSYNC: u16 = 1 << 3;
pub const FDFLAG_SYNC: u16 = 1 << 4;

pub const O_CREAT: u16 = 1 << 0;
pub const O_DIRECTORY: u16 = 1 << 1;
pub const O_EXCL: u16 = 1 << 2;
pub const O_TRUNC: u16 = 1 << 3;

pub const LOOKUP_SYMLINK_FOLLOW: u32 = 1 << 0;

pub const FILESTAT_SET_ATIM: u16 = 1 << 0;
pub const FILESTAT_SET_ATIM_NOW: u16 = 1 << 1;
pub const FILESTAT_SET_MTIM: u16 = 1 << 2;
pub const FILESTAT_SET_MTIM_NOW: u16 = 1 << 3;

pub const WHENCE_SET: u8 = 0;
pub const WHENCE_CUR: u8 = 1;
pub const WHENCE_END: u8 = 2;

// Only Linux passes advice on to the host.
#[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
pub const ADVICE_NORMAL: u8 = 0;
#[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
pub const ADVICE_SEQUENTIAL: u8 = 1;
#[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
pub const ADVICE_RANDOM: u8 = 2;
#[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
pub const ADVICE_WILLNEED: u8 = 3;
#[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
pub const ADVICE_DONTNEED: u8 = 4;
pub const ADVICE_NOREUSE: u8 = 5;

pub const CLOCK_REALTIME: u32 = 0;
pub const CLOCK_MONOTONIC: u32 = 1;
pub const CLOCK_PROCESS_CPUTIME_ID: u32 = 2;
pub const CLOCK_THREAD_CPUTIME_ID: u32 = 3;

pub const EVENTTYPE_CLOCK: u8 = 0;
pub const EVENTTYPE_FD_READ: u8 = 1;
pub const EVENTTYPE_FD_WRITE: u8 = 2;
pub const EVENT_FD_READWRITE_HANGUP: u16 = 1 << 0;
pub const SUBSCRIPTION_CLOCK_ABSTIME: u16 = 1 << 0;

pub const PREOPENTYPE_DIR: u8 = 0;

pub const SHUT_WR: u8 = 1 << 1;

pub const SIZE_IOVEC: u64 = 8;
pub const SIZE_DIRENT: usize = 24;
pub const SIZE_FDSTAT: u64 = 24;
pub const SIZE_FILESTAT: u64 = 64;
pub const SIZE_PRESTAT: u64 = 8;
pub const SIZE_EVENT: u64 = 32;
pub const SIZE_SUBSCRIPTION: u64 = 48;

pub const NANOS_PER_SEC: u64 = 1_000_000_000;
