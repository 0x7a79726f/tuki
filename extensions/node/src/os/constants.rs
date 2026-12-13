use tuki_core::values::{Ctx, Object, Result};

pub(super) fn create(ctx: Ctx<'_>) -> Result<Object<'_>> {
    let constants = Object::new(ctx)?;
    let signals = Object::new(ctx)?;
    let errno = Object::new(ctx)?;
    let dlopen = Object::new(ctx)?;
    let priority = Object::new(ctx)?;
    #[cfg(unix)]
    {
        macro_rules! values {
            ($target:ident, $($name:ident),* $(,)?) => {
                $($target.set(stringify!($name), libc::$name as i32)?;)*
            };
        }
        values!(
            signals, SIGHUP, SIGINT, SIGQUIT, SIGILL, SIGTRAP, SIGABRT, SIGBUS, SIGFPE, SIGKILL,
            SIGUSR1, SIGSEGV, SIGUSR2, SIGPIPE, SIGALRM, SIGTERM, SIGCHLD, SIGCONT, SIGSTOP,
            SIGTSTP, SIGTTIN, SIGTTOU, SIGURG, SIGXCPU, SIGXFSZ, SIGVTALRM, SIGPROF, SIGWINCH,
            SIGIO, SIGSYS
        );
        #[cfg(target_os = "linux")]
        values!(signals, SIGSTKFLT, SIGPWR, SIGPOLL);
        #[cfg(target_os = "macos")]
        values!(signals, SIGINFO, SIGEMT);
        values!(
            errno,
            E2BIG,
            EACCES,
            EADDRINUSE,
            EADDRNOTAVAIL,
            EAFNOSUPPORT,
            EAGAIN,
            EALREADY,
            EBADF,
            EBADMSG,
            EBUSY,
            ECANCELED,
            ECHILD,
            ECONNABORTED,
            ECONNREFUSED,
            ECONNRESET,
            EDEADLK,
            EDESTADDRREQ,
            EDOM,
            EDQUOT,
            EEXIST,
            EFAULT,
            EFBIG,
            EHOSTUNREACH,
            EIDRM,
            EILSEQ,
            EINPROGRESS,
            EINTR,
            EINVAL,
            EIO,
            EISCONN,
            EISDIR,
            ELOOP,
            EMFILE,
            EMLINK,
            EMSGSIZE,
            EMULTIHOP,
            ENAMETOOLONG,
            ENETDOWN,
            ENETRESET,
            ENETUNREACH,
            ENFILE,
            ENOBUFS,
            ENODATA,
            ENODEV,
            ENOENT,
            ENOEXEC,
            ENOLCK,
            ENOLINK,
            ENOMEM,
            ENOMSG,
            ENOPROTOOPT,
            ENOSPC,
            ENOSR,
            ENOSTR,
            ENOSYS,
            ENOTCONN,
            ENOTDIR,
            ENOTEMPTY,
            ENOTSOCK,
            ENOTSUP,
            ENOTTY,
            ENXIO,
            EOPNOTSUPP,
            EOVERFLOW,
            EPERM,
            EPIPE,
            EPROTO,
            EPROTONOSUPPORT,
            EPROTOTYPE,
            ERANGE,
            EROFS,
            ESPIPE,
            ESRCH,
            ESTALE,
            ETIME,
            ETIMEDOUT,
            ETXTBSY,
            EWOULDBLOCK,
            EXDEV,
            ENOTRECOVERABLE,
            EOWNERDEAD
        );
        values!(dlopen, RTLD_LAZY, RTLD_NOW, RTLD_GLOBAL, RTLD_LOCAL);
        #[cfg(target_os = "macos")]
        values!(dlopen, RTLD_FIRST);
        #[cfg(target_os = "linux")]
        values!(dlopen, RTLD_DEEPBIND);
        signals.set("SIGIOT", libc::SIGABRT)?;
    }
    #[cfg(windows)]
    {
        for (name, value) in [
            ("SIGINT", 2),
            ("SIGILL", 4),
            ("SIGABRT", 22),
            ("SIGFPE", 8),
            ("SIGSEGV", 11),
            ("SIGTERM", 15),
            ("SIGBREAK", 21),
        ] {
            signals.set(name, value)?;
        }
        // Microsoft Universal CRT errno values, not Win32 GetLastError values.
        for (name, value) in [
            ("EPERM", 1),
            ("ENOENT", 2),
            ("ESRCH", 3),
            ("EINTR", 4),
            ("EIO", 5),
            ("ENXIO", 6),
            ("E2BIG", 7),
            ("ENOEXEC", 8),
            ("EBADF", 9),
            ("ECHILD", 10),
            ("EAGAIN", 11),
            ("ENOMEM", 12),
            ("EACCES", 13),
            ("EFAULT", 14),
            ("EBUSY", 16),
            ("EEXIST", 17),
            ("EXDEV", 18),
            ("ENODEV", 19),
            ("ENOTDIR", 20),
            ("EISDIR", 21),
            ("EINVAL", 22),
            ("ENFILE", 23),
            ("EMFILE", 24),
            ("ENOTTY", 25),
            ("EFBIG", 27),
            ("ENOSPC", 28),
            ("ESPIPE", 29),
            ("EROFS", 30),
            ("EMLINK", 31),
            ("EPIPE", 32),
            ("EDOM", 33),
            ("ERANGE", 34),
            ("EDEADLK", 36),
            ("ENAMETOOLONG", 38),
            ("ENOLCK", 39),
            ("ENOSYS", 40),
            ("ENOTEMPTY", 41),
            ("EILSEQ", 42),
            ("EADDRINUSE", 100),
            ("EADDRNOTAVAIL", 101),
            ("EAFNOSUPPORT", 102),
            ("EALREADY", 103),
            ("EBADMSG", 104),
            ("ECANCELED", 105),
            ("ECONNABORTED", 106),
            ("ECONNREFUSED", 107),
            ("ECONNRESET", 108),
            ("EDESTADDRREQ", 109),
            ("EHOSTUNREACH", 110),
            ("EIDRM", 111),
            ("EINPROGRESS", 112),
            ("EISCONN", 113),
            ("ELOOP", 114),
            ("EMSGSIZE", 115),
            ("ENETDOWN", 116),
            ("ENETRESET", 117),
            ("ENETUNREACH", 118),
            ("ENOBUFS", 119),
            ("ENODATA", 120),
            ("ENOLINK", 121),
            ("ENOMSG", 122),
            ("ENOPROTOOPT", 123),
            ("ENOSR", 124),
            ("ENOSTR", 125),
            ("ENOTCONN", 126),
            ("ENOTRECOVERABLE", 127),
            ("ENOTSOCK", 128),
            ("ENOTSUP", 129),
            ("EOPNOTSUPP", 130),
            ("EOTHER", 131),
            ("EOVERFLOW", 132),
            ("EOWNERDEAD", 133),
            ("EPROTO", 134),
            ("EPROTONOSUPPORT", 135),
            ("EPROTOTYPE", 136),
            ("ETIME", 137),
            ("ETIMEDOUT", 138),
            ("ETXTBSY", 139),
            ("EWOULDBLOCK", 140),
            ("WSAEINTR", 10004),
            ("WSAEACCES", 10013),
            ("WSAEFAULT", 10014),
            ("WSAEINVAL", 10022),
            ("WSAEMFILE", 10024),
            ("WSAEWOULDBLOCK", 10035),
            ("WSAEINPROGRESS", 10036),
            ("WSAEALREADY", 10037),
            ("WSAENOTSOCK", 10038),
            ("WSAEDESTADDRREQ", 10039),
            ("WSAEMSGSIZE", 10040),
            ("WSAEPROTOTYPE", 10041),
            ("WSAENOPROTOOPT", 10042),
            ("WSAEPROTONOSUPPORT", 10043),
            ("WSAEAFNOSUPPORT", 10047),
            ("WSAEADDRINUSE", 10048),
            ("WSAEADDRNOTAVAIL", 10049),
            ("WSAENETDOWN", 10050),
            ("WSAENETUNREACH", 10051),
            ("WSAENETRESET", 10052),
            ("WSAECONNABORTED", 10053),
            ("WSAECONNRESET", 10054),
            ("WSAENOBUFS", 10055),
            ("WSAEISCONN", 10056),
            ("WSAENOTCONN", 10057),
            ("WSAETIMEDOUT", 10060),
            ("WSAECONNREFUSED", 10061),
            ("WSAEHOSTUNREACH", 10065),
        ] {
            errno.set(name, value)?;
        }
    }
    for (name, value) in [
        ("PRIORITY_LOW", 19),
        ("PRIORITY_BELOW_NORMAL", 10),
        ("PRIORITY_NORMAL", 0),
        ("PRIORITY_ABOVE_NORMAL", -7),
        ("PRIORITY_HIGH", -14),
        ("PRIORITY_HIGHEST", -20),
    ] {
        priority.set(name, value)?;
    }
    constants.set("signals", signals)?;
    constants.set("errno", errno)?;
    constants.set("dlopen", dlopen)?;
    constants.set("priority", priority)?;
    constants.set("UV_UDP_REUSEADDR", 4)?;
    Ok(constants)
}
