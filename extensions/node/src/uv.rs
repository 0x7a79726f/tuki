//! libuv error names, numbers and messages for Node-style errors.
//!
//! Node reports operating system errors with libuv's names and messages from
//! `UV_ERRNO_MAP` in deps/uv/include/uv.h. On Unix the number is the negated `errno`.
//! On Windows, libuv translates Win32 and Winsock errors as deps/uv/src/win/error.c does
//! and uses its own negative numbers from deps/uv/include/uv/errno.h.

use std::io;

use tuki_core::values::{Ctx, Error, Object, Result};

/// A libuv error: its negative number, name and description.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UvError {
    pub errno: i32,
    pub code: &'static str,
    pub message: &'static str,
}

const UNKNOWN: &str = "UNKNOWN";
const UNKNOWN_MESSAGE: &str = "unknown error";

fn message(code: &str) -> &'static str {
    match code {
        "E2BIG" => "argument list too long",
        "EACCES" => "permission denied",
        "EADDRINUSE" => "address already in use",
        "EADDRNOTAVAIL" => "address not available",
        "EAFNOSUPPORT" => "address family not supported",
        "EAGAIN" => "resource temporarily unavailable",
        "EALREADY" => "connection already in progress",
        "EBADF" => "bad file descriptor",
        "EBUSY" => "resource busy or locked",
        "ECANCELED" => "operation canceled",
        "ECHARSET" => "invalid Unicode character",
        "ECONNABORTED" => "software caused connection abort",
        "ECONNREFUSED" => "connection refused",
        "ECONNRESET" => "connection reset by peer",
        "EDESTADDRREQ" => "destination address required",
        "EEXIST" => "file already exists",
        "EFAULT" => "bad address in system call argument",
        "EFBIG" => "file too large",
        "EHOSTUNREACH" => "host is unreachable",
        "EINTR" => "interrupted system call",
        "EINVAL" => "invalid argument",
        "EIO" => "i/o error",
        "EISCONN" => "socket is already connected",
        "EISDIR" => "illegal operation on a directory",
        "ELOOP" => "too many symbolic links encountered",
        "EMFILE" => "too many open files",
        "EMSGSIZE" => "message too long",
        "ENAMETOOLONG" => "name too long",
        "ENETDOWN" => "network is down",
        "ENETUNREACH" => "network is unreachable",
        "ENFILE" => "file table overflow",
        "ENOBUFS" => "no buffer space available",
        "ENODEV" => "no such device",
        "ENOENT" => "no such file or directory",
        "ENOMEM" => "not enough memory",
        "ENONET" => "machine is not on the network",
        "ENOPROTOOPT" => "protocol not available",
        "ENOSPC" => "no space left on device",
        "ENOSYS" => "function not implemented",
        "ENOTCONN" => "socket is not connected",
        "ENOTDIR" => "not a directory",
        "ENOTEMPTY" => "directory not empty",
        "ENOTSOCK" => "socket operation on non-socket",
        "ENOTSUP" => "operation not supported on socket",
        "EOVERFLOW" => "value too large for defined data type",
        "EPERM" => "operation not permitted",
        "EPIPE" => "broken pipe",
        "EPROTO" => "protocol error",
        "EPROTONOSUPPORT" => "protocol not supported",
        "EPROTOTYPE" => "protocol wrong type for socket",
        "ERANGE" => "result too large",
        "EROFS" => "read-only file system",
        "ESHUTDOWN" => "cannot send after transport endpoint shutdown",
        "ESPIPE" => "invalid seek",
        "ESRCH" => "no such process",
        "ETIMEDOUT" => "connection timed out",
        "ETXTBSY" => "text file is busy",
        "EXDEV" => "cross-device link not permitted",
        "EOF" => "end of file",
        "ENXIO" => "no such device or address",
        "EMLINK" => "too many links",
        "EHOSTDOWN" => "host is down",
        "EREMOTEIO" => "remote I/O error",
        "ENOTTY" => "inappropriate ioctl for device",
        "EFTYPE" => "inappropriate file type or format",
        "EILSEQ" => "illegal byte sequence",
        "ESOCKTNOSUPPORT" => "socket type not supported",
        "ENODATA" => "no data available",
        "EUNATCH" => "protocol driver not attached",
        "ENOEXEC" => "exec format error",
        _ => UNKNOWN_MESSAGE,
    }
}

/// The libuv name for an error that did not come from the operating system.
fn kind_code(kind: io::ErrorKind) -> &'static str {
    use io::ErrorKind::*;

    match kind {
        NotFound => "ENOENT",
        PermissionDenied => "EACCES",
        AlreadyExists => "EEXIST",
        InvalidInput | InvalidFilename => "EINVAL",
        IsADirectory => "EISDIR",
        NotADirectory => "ENOTDIR",
        DirectoryNotEmpty => "ENOTEMPTY",
        ReadOnlyFilesystem => "EROFS",
        CrossesDevices => "EXDEV",
        TooManyLinks => "EMLINK",
        StorageFull => "ENOSPC",
        FileTooLarge => "EFBIG",
        ResourceBusy => "EBUSY",
        Unsupported => "ENOSYS",
        OutOfMemory => "ENOMEM",
        Interrupted => "EINTR",
        WouldBlock => "EAGAIN",
        ConnectionRefused => "ECONNREFUSED",
        ConnectionReset => "ECONNRESET",
        ConnectionAborted => "ECONNABORTED",
        AddrInUse => "EADDRINUSE",
        AddrNotAvailable => "EADDRNOTAVAIL",
        BrokenPipe => "EPIPE",
        TimedOut => "ETIMEDOUT",
        _ => "EIO",
    }
}

#[cfg(unix)]
fn unix_code(errno: i32) -> Option<&'static str> {
    Some(match errno {
        libc::E2BIG => "E2BIG",
        libc::EACCES => "EACCES",
        libc::EADDRINUSE => "EADDRINUSE",
        libc::EADDRNOTAVAIL => "EADDRNOTAVAIL",
        libc::EAFNOSUPPORT => "EAFNOSUPPORT",
        libc::EAGAIN => "EAGAIN",
        libc::EALREADY => "EALREADY",
        libc::EBADF => "EBADF",
        libc::EBUSY => "EBUSY",
        libc::ECANCELED => "ECANCELED",
        libc::ECONNABORTED => "ECONNABORTED",
        libc::ECONNREFUSED => "ECONNREFUSED",
        libc::ECONNRESET => "ECONNRESET",
        libc::EDESTADDRREQ => "EDESTADDRREQ",
        libc::EEXIST => "EEXIST",
        libc::EFAULT => "EFAULT",
        libc::EFBIG => "EFBIG",
        libc::EHOSTUNREACH => "EHOSTUNREACH",
        libc::EINTR => "EINTR",
        libc::EINVAL => "EINVAL",
        libc::EIO => "EIO",
        libc::EISCONN => "EISCONN",
        libc::EISDIR => "EISDIR",
        libc::ELOOP => "ELOOP",
        libc::EMFILE => "EMFILE",
        libc::EMSGSIZE => "EMSGSIZE",
        libc::ENAMETOOLONG => "ENAMETOOLONG",
        libc::ENETDOWN => "ENETDOWN",
        libc::ENETUNREACH => "ENETUNREACH",
        libc::ENFILE => "ENFILE",
        libc::ENOBUFS => "ENOBUFS",
        libc::ENODEV => "ENODEV",
        libc::ENOENT => "ENOENT",
        libc::ENOMEM => "ENOMEM",
        #[cfg(target_os = "linux")]
        libc::ENONET => "ENONET",
        libc::ENOPROTOOPT => "ENOPROTOOPT",
        libc::ENOSPC => "ENOSPC",
        libc::ENOSYS => "ENOSYS",
        libc::ENOTCONN => "ENOTCONN",
        libc::ENOTDIR => "ENOTDIR",
        libc::ENOTEMPTY => "ENOTEMPTY",
        libc::ENOTSOCK => "ENOTSOCK",
        libc::ENOTSUP => "ENOTSUP",
        libc::EOVERFLOW => "EOVERFLOW",
        libc::EPERM => "EPERM",
        libc::EPIPE => "EPIPE",
        libc::EPROTO => "EPROTO",
        libc::EPROTONOSUPPORT => "EPROTONOSUPPORT",
        libc::EPROTOTYPE => "EPROTOTYPE",
        libc::ERANGE => "ERANGE",
        libc::EROFS => "EROFS",
        libc::ESHUTDOWN => "ESHUTDOWN",
        libc::ESPIPE => "ESPIPE",
        libc::ESRCH => "ESRCH",
        libc::ETIMEDOUT => "ETIMEDOUT",
        libc::ETXTBSY => "ETXTBSY",
        libc::EXDEV => "EXDEV",
        libc::ENXIO => "ENXIO",
        libc::EMLINK => "EMLINK",
        libc::EHOSTDOWN => "EHOSTDOWN",
        #[cfg(target_os = "linux")]
        libc::EREMOTEIO => "EREMOTEIO",
        libc::ENOTTY => "ENOTTY",
        #[cfg(target_os = "macos")]
        libc::EFTYPE => "EFTYPE",
        libc::EILSEQ => "EILSEQ",
        libc::ESOCKTNOSUPPORT => "ESOCKTNOSUPPORT",
        #[cfg(not(target_os = "freebsd"))]
        libc::ENODATA => "ENODATA",
        #[cfg(target_os = "linux")]
        libc::EUNATCH => "EUNATCH",
        libc::ENOEXEC => "ENOEXEC",
        _ => return None,
    })
}

#[cfg(unix)]
fn code_errno(code: &str) -> i32 {
    let errno = match code {
        "ENOENT" => libc::ENOENT,
        "EACCES" => libc::EACCES,
        "EEXIST" => libc::EEXIST,
        "EINVAL" => libc::EINVAL,
        "EISDIR" => libc::EISDIR,
        "ENOTDIR" => libc::ENOTDIR,
        "ENOTEMPTY" => libc::ENOTEMPTY,
        "EROFS" => libc::EROFS,
        "EXDEV" => libc::EXDEV,
        "EMLINK" => libc::EMLINK,
        "ELOOP" => libc::ELOOP,
        "ENOSPC" => libc::ENOSPC,
        "EFBIG" => libc::EFBIG,
        "EBUSY" => libc::EBUSY,
        "ENOSYS" => libc::ENOSYS,
        "ENOMEM" => libc::ENOMEM,
        "EINTR" => libc::EINTR,
        "EAGAIN" => libc::EAGAIN,
        "ECONNREFUSED" => libc::ECONNREFUSED,
        "ECONNRESET" => libc::ECONNRESET,
        "ECONNABORTED" => libc::ECONNABORTED,
        "EADDRINUSE" => libc::EADDRINUSE,
        "EADDRNOTAVAIL" => libc::EADDRNOTAVAIL,
        "EPIPE" => libc::EPIPE,
        "ETIMEDOUT" => libc::ETIMEDOUT,
        _ => libc::EIO,
    };

    -errno
}

/// libuv's numbers on Windows, from deps/uv/include/uv/errno.h.
#[cfg(windows)]
fn code_errno(code: &str) -> i32 {
    match code {
        "E2BIG" => -4093,
        "EACCES" => -4092,
        "EADDRINUSE" => -4091,
        "EADDRNOTAVAIL" => -4090,
        "EAFNOSUPPORT" => -4089,
        "EAGAIN" => -4088,
        "EALREADY" => -4084,
        "EBADF" => -4083,
        "EBUSY" => -4082,
        "ECANCELED" => -4081,
        "ECHARSET" => -4080,
        "ECONNABORTED" => -4079,
        "ECONNREFUSED" => -4078,
        "ECONNRESET" => -4077,
        "EDESTADDRREQ" => -4076,
        "EEXIST" => -4075,
        "EFAULT" => -4074,
        "EHOSTUNREACH" => -4073,
        "EINTR" => -4072,
        "EINVAL" => -4071,
        "EIO" => -4070,
        "EISCONN" => -4069,
        "EISDIR" => -4068,
        "ELOOP" => -4067,
        "EMFILE" => -4066,
        "EMSGSIZE" => -4065,
        "ENAMETOOLONG" => -4064,
        "ENETDOWN" => -4063,
        "ENETUNREACH" => -4062,
        "ENFILE" => -4061,
        "ENOBUFS" => -4060,
        "ENODEV" => -4059,
        "ENOENT" => -4058,
        "ENOMEM" => -4057,
        "ENONET" => -4056,
        "ENOSPC" => -4055,
        "ENOSYS" => -4054,
        "ENOTCONN" => -4053,
        "ENOTDIR" => -4052,
        "ENOTEMPTY" => -4051,
        "ENOTSOCK" => -4050,
        "ENOTSUP" => -4049,
        "EPERM" => -4048,
        "EPIPE" => -4047,
        "EPROTO" => -4046,
        "EPROTONOSUPPORT" => -4045,
        "EPROTOTYPE" => -4044,
        "EROFS" => -4043,
        "ESHUTDOWN" => -4042,
        "ESPIPE" => -4041,
        "ESRCH" => -4040,
        "ETIMEDOUT" => -4039,
        "ETXTBSY" => -4038,
        "EXDEV" => -4037,
        "EFBIG" => -4036,
        "ENOPROTOOPT" => -4035,
        "ERANGE" => -4034,
        "ENXIO" => -4033,
        "EMLINK" => -4032,
        "EHOSTDOWN" => -4031,
        "EREMOTEIO" => -4030,
        "ENOTTY" => -4029,
        "EFTYPE" => -4028,
        "EILSEQ" => -4027,
        "EOVERFLOW" => -4026,
        "ESOCKTNOSUPPORT" => -4025,
        "ENODATA" => -4024,
        "EUNATCH" => -4023,
        "ENOEXEC" => -4022,
        "EOF" => -4095,
        _ => -4094,
    }
}

/// Follows `uv_translate_sys_error()` in deps/uv/src/win/error.c.
#[cfg(windows)]
fn windows_code(error: i32) -> &'static str {
    match error {
        10013 | 740 | 1920 => "EACCES",
        1227 | 10048 => "EADDRINUSE",
        10049 => "EADDRNOTAVAIL",
        10047 => "EAFNOSUPPORT",
        10035 | 232 => "EAGAIN",
        10037 => "EALREADY",
        1004 | 6 => "EBADF",
        33 | 231 | 32 => "EBUSY",
        995 | 10004 => "ECANCELED",
        1113 => "ECHARSET",
        1236 | 10053 => "ECONNABORTED",
        1225 | 10061 => "ECONNREFUSED",
        64 | 10054 => "ECONNRESET",
        183 | 80 => "EEXIST",
        998 | 10014 => "EFAULT",
        1232 | 10065 => "EHOSTUNREACH",
        122 | 13 | 87 | 1464 | 10022 | 10046 => "EINVAL",
        1102 | 1111 | 23 | 1166 | 1165 | 1393 | 1129 | 1101 | 31 | 1106 | 1117 | 1104 | 205
        | 110 | 1103 | 156 => "EIO",
        10056 => "EISCONN",
        1921 => "ELOOP",
        4 | 10024 => "EMFILE",
        10040 => "EMSGSIZE",
        111 | 206 => "ENAMETOOLONG",
        1231 | 10051 => "ENETUNREACH",
        10055 => "ENOBUFS",
        161 | 267 | 203 | 2 | 123 | 15 | 4392 | 126 | 3 | 11001 | 11004 => "ENOENT",
        8 | 14 => "ENOMEM",
        82 | 112 | 277 | 1100 | 39 => "ENOSPC",
        2250 | 10057 => "ENOTCONN",
        145 => "ENOTEMPTY",
        10038 => "ENOTSOCK",
        50 => "ENOTSUP",
        109 => "EOF",
        5 | 1314 => "EPERM",
        230 | 233 | 10058 => "EPIPE",
        10043 => "EPROTONOSUPPORT",
        19 => "EROFS",
        121 | 10060 => "ETIMEDOUT",
        17 => "EXDEV",
        1 => "EISDIR",
        208 => "E2BIG",
        10044 => "ESOCKTNOSUPPORT",
        193 => "EFTYPE",
        _ => UNKNOWN,
    }
}

/// Translate an I/O error the way libuv reports it.
pub fn translate(error: &io::Error) -> UvError {
    #[cfg(unix)]
    if let Some(errno) = error.raw_os_error() {
        let code = unix_code(errno).unwrap_or(UNKNOWN);

        return UvError {
            errno: -errno,
            code,
            message: message(code),
        };
    }

    #[cfg(windows)]
    if let Some(raw) = error.raw_os_error() {
        let code = windows_code(raw);

        return UvError {
            errno: code_errno(code),
            code,
            message: message(code),
        };
    }

    let code = kind_code(error.kind());

    UvError {
        errno: code_errno(code),
        code,
        message: message(code),
    }
}

/// The error context that Node's `uvException()` and `SystemError` read, as a plain
/// object with `errno`, `code`, `message` and `syscall`, plus `path` and `dest` when
/// given. JavaScript wrappers turn it into the error they throw.
pub fn context<'js>(
    ctx: Ctx<'js>,
    error: &io::Error,
    syscall: &str,
    path: Option<&str>,
    dest: Option<&str>,
) -> Result<Object<'js>> {
    let error = translate(error);
    let object = Object::new(ctx)?;

    object.set("errno", error.errno)?;
    object.set("code", error.code)?;
    object.set("message", error.message)?;
    object.set("syscall", syscall)?;

    if let Some(path) = path {
        object.set("path", path)?;
    }

    if let Some(dest) = dest {
        object.set("dest", dest)?;
    }

    Ok(object)
}

/// Throw the context for `error`. See [`context`].
pub fn throw_context(
    ctx: Ctx<'_>,
    error: &io::Error,
    syscall: &str,
    path: Option<&str>,
    dest: Option<&str>,
) -> Error {
    match context(ctx, error, syscall, path, dest) {
        Ok(object) => Error::throw(object.as_value()),
        Err(error) => error,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn unix_errors_use_negated_errno_and_libuv_messages() {
        let error = translate(&io::Error::from_raw_os_error(libc::ENOENT));

        assert_eq!(
            error,
            UvError {
                errno: -libc::ENOENT,
                code: "ENOENT",
                message: "no such file or directory",
            }
        );

        let error = translate(&io::Error::from_raw_os_error(libc::EISDIR));

        assert_eq!(error.message, "illegal operation on a directory");
    }

    #[test]
    fn unmapped_and_synthetic_errors_follow_libuv() {
        let error = translate(&io::Error::from_raw_os_error(libc::EDQUOT));

        assert_eq!(error.code, "UNKNOWN");
        assert_eq!(error.message, "unknown error");
        assert_eq!(error.errno, -libc::EDQUOT);

        let error = translate(&io::Error::from(io::ErrorKind::InvalidInput));

        assert_eq!(error.code, "EINVAL");
        assert_eq!(error.errno, -libc::EINVAL);
    }
}

/// The same platform error names used by the native adapters.
pub fn error_table() -> Vec<UvError> {
    let mut entries = Vec::new();
    let mut add = |errno, code: &'static str| {
        entries.push(UvError {
            errno,
            code,
            message: message(code),
        })
    };
    #[cfg(unix)]
    {
        add(-libc::E2BIG, "E2BIG");
        add(-libc::EACCES, "EACCES");
        add(-libc::EADDRINUSE, "EADDRINUSE");
        add(-libc::EADDRNOTAVAIL, "EADDRNOTAVAIL");
        add(-libc::EAFNOSUPPORT, "EAFNOSUPPORT");
        add(-libc::EAGAIN, "EAGAIN");
        add(-libc::EALREADY, "EALREADY");
        add(-libc::EBADF, "EBADF");
        add(-libc::EBUSY, "EBUSY");
        add(-libc::ECANCELED, "ECANCELED");
        add(-libc::ECONNABORTED, "ECONNABORTED");
        add(-libc::ECONNREFUSED, "ECONNREFUSED");
        add(-libc::ECONNRESET, "ECONNRESET");
        add(-libc::EDESTADDRREQ, "EDESTADDRREQ");
        add(-libc::EEXIST, "EEXIST");
        add(-libc::EFAULT, "EFAULT");
        add(-libc::EFBIG, "EFBIG");
        add(-libc::EHOSTUNREACH, "EHOSTUNREACH");
        add(-libc::EINTR, "EINTR");
        add(-libc::EINVAL, "EINVAL");
        add(-libc::EIO, "EIO");
        add(-libc::EISCONN, "EISCONN");
        add(-libc::EISDIR, "EISDIR");
        add(-libc::ELOOP, "ELOOP");
        add(-libc::EMFILE, "EMFILE");
        add(-libc::EMSGSIZE, "EMSGSIZE");
        add(-libc::ENAMETOOLONG, "ENAMETOOLONG");
        add(-libc::ENETDOWN, "ENETDOWN");
        add(-libc::ENETUNREACH, "ENETUNREACH");
        add(-libc::ENFILE, "ENFILE");
        add(-libc::ENOBUFS, "ENOBUFS");
        add(-libc::ENODEV, "ENODEV");
        add(-libc::ENOENT, "ENOENT");
        add(-libc::ENOMEM, "ENOMEM");
        #[cfg(target_os = "linux")]
        add(-libc::ENONET, "ENONET");
        add(-libc::ENOPROTOOPT, "ENOPROTOOPT");
        add(-libc::ENOSPC, "ENOSPC");
        add(-libc::ENOSYS, "ENOSYS");
        add(-libc::ENOTCONN, "ENOTCONN");
        add(-libc::ENOTDIR, "ENOTDIR");
        add(-libc::ENOTEMPTY, "ENOTEMPTY");
        add(-libc::ENOTSOCK, "ENOTSOCK");
        add(-libc::ENOTSUP, "ENOTSUP");
        add(-libc::EOVERFLOW, "EOVERFLOW");
        add(-libc::EPERM, "EPERM");
        add(-libc::EPIPE, "EPIPE");
        add(-libc::EPROTO, "EPROTO");
        add(-libc::EPROTONOSUPPORT, "EPROTONOSUPPORT");
        add(-libc::EPROTOTYPE, "EPROTOTYPE");
        add(-libc::ERANGE, "ERANGE");
        add(-libc::EROFS, "EROFS");
        add(-libc::ESHUTDOWN, "ESHUTDOWN");
        add(-libc::ESPIPE, "ESPIPE");
        add(-libc::ESRCH, "ESRCH");
        add(-libc::ETIMEDOUT, "ETIMEDOUT");
        add(-libc::ETXTBSY, "ETXTBSY");
        add(-libc::EXDEV, "EXDEV");
        add(-libc::ENXIO, "ENXIO");
        add(-libc::EMLINK, "EMLINK");
        add(-libc::EHOSTDOWN, "EHOSTDOWN");
        #[cfg(target_os = "linux")]
        add(-libc::EREMOTEIO, "EREMOTEIO");
        add(-libc::ENOTTY, "ENOTTY");
        #[cfg(target_os = "macos")]
        add(-libc::EFTYPE, "EFTYPE");
        add(-libc::EILSEQ, "EILSEQ");
        add(-libc::ESOCKTNOSUPPORT, "ESOCKTNOSUPPORT");
        #[cfg(not(target_os = "freebsd"))]
        add(-libc::ENODATA, "ENODATA");
        #[cfg(target_os = "linux")]
        add(-libc::EUNATCH, "EUNATCH");
        add(-libc::ENOEXEC, "ENOEXEC");
        add(-4095, "EOF");
    }
    #[cfg(windows)]
    {
        add(-4093, "E2BIG");
        add(-4092, "EACCES");
        add(-4091, "EADDRINUSE");
        add(-4090, "EADDRNOTAVAIL");
        add(-4089, "EAFNOSUPPORT");
        add(-4088, "EAGAIN");
        add(-4084, "EALREADY");
        add(-4083, "EBADF");
        add(-4082, "EBUSY");
        add(-4081, "ECANCELED");
        add(-4080, "ECHARSET");
        add(-4079, "ECONNABORTED");
        add(-4078, "ECONNREFUSED");
        add(-4077, "ECONNRESET");
        add(-4076, "EDESTADDRREQ");
        add(-4075, "EEXIST");
        add(-4074, "EFAULT");
        add(-4073, "EHOSTUNREACH");
        add(-4072, "EINTR");
        add(-4071, "EINVAL");
        add(-4070, "EIO");
        add(-4069, "EISCONN");
        add(-4068, "EISDIR");
        add(-4067, "ELOOP");
        add(-4066, "EMFILE");
        add(-4065, "EMSGSIZE");
        add(-4064, "ENAMETOOLONG");
        add(-4063, "ENETDOWN");
        add(-4062, "ENETUNREACH");
        add(-4061, "ENFILE");
        add(-4060, "ENOBUFS");
        add(-4059, "ENODEV");
        add(-4058, "ENOENT");
        add(-4057, "ENOMEM");
        add(-4056, "ENONET");
        add(-4055, "ENOSPC");
        add(-4054, "ENOSYS");
        add(-4053, "ENOTCONN");
        add(-4052, "ENOTDIR");
        add(-4051, "ENOTEMPTY");
        add(-4050, "ENOTSOCK");
        add(-4049, "ENOTSUP");
        add(-4048, "EPERM");
        add(-4047, "EPIPE");
        add(-4046, "EPROTO");
        add(-4045, "EPROTONOSUPPORT");
        add(-4044, "EPROTOTYPE");
        add(-4043, "EROFS");
        add(-4042, "ESHUTDOWN");
        add(-4041, "ESPIPE");
        add(-4040, "ESRCH");
        add(-4039, "ETIMEDOUT");
        add(-4038, "ETXTBSY");
        add(-4037, "EXDEV");
        add(-4036, "EFBIG");
        add(-4035, "ENOPROTOOPT");
        add(-4034, "ERANGE");
        add(-4033, "ENXIO");
        add(-4032, "EMLINK");
        add(-4031, "EHOSTDOWN");
        add(-4030, "EREMOTEIO");
        add(-4029, "ENOTTY");
        add(-4028, "EFTYPE");
        add(-4027, "EILSEQ");
        add(-4026, "EOVERFLOW");
        add(-4025, "ESOCKTNOSUPPORT");
        add(-4024, "ENODATA");
        add(-4023, "EUNATCH");
        add(-4022, "ENOEXEC");
        add(-4095, "EOF");
    }
    add(-4094, "UNKNOWN");
    for (number, name, description) in [
        (-3000, "EAI_ADDRFAMILY", "address family not supported"),
        (-3001, "EAI_AGAIN", "temporary failure"),
        (-3002, "EAI_BADFLAGS", "bad ai_flags value"),
        (-3003, "EAI_CANCELED", "request canceled"),
        (-3004, "EAI_FAIL", "permanent failure"),
        (-3005, "EAI_FAMILY", "ai_family not supported"),
        (-3006, "EAI_MEMORY", "out of memory"),
        (-3007, "EAI_NODATA", "no address"),
        (-3008, "EAI_NONAME", "unknown node or service"),
        (-3009, "EAI_OVERFLOW", "argument buffer overflow"),
        (
            -3010,
            "EAI_SERVICE",
            "service not available for socket type",
        ),
        (-3011, "EAI_SOCKTYPE", "socket type not supported"),
        (-3013, "EAI_BADHINTS", "invalid value for hints"),
        (-3014, "EAI_PROTOCOL", "resolved protocol is unknown"),
    ] {
        entries.push(UvError {
            errno: number,
            code: name,
            message: description,
        });
    }
    entries
}
