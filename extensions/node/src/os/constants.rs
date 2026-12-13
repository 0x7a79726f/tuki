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
        // Node's order from src/node_constants.cc, including the SIGIOT alias.
        values!(
            signals, SIGHUP, SIGINT, SIGQUIT, SIGILL, SIGTRAP, SIGABRT, SIGIOT, SIGBUS, SIGFPE,
            SIGKILL, SIGUSR1, SIGSEGV, SIGUSR2, SIGPIPE, SIGALRM, SIGTERM, SIGCHLD
        );
        #[cfg(target_os = "linux")]
        values!(signals, SIGSTKFLT);
        values!(
            signals, SIGCONT, SIGSTOP, SIGTSTP, SIGTTIN, SIGTTOU, SIGURG, SIGXCPU, SIGXFSZ,
            SIGVTALRM, SIGPROF, SIGWINCH, SIGIO
        );
        #[cfg(target_os = "linux")]
        values!(signals, SIGPOLL, SIGPWR);
        #[cfg(target_os = "macos")]
        values!(signals, SIGINFO);
        values!(signals, SIGSYS);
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
            EXDEV
        );
        values!(dlopen, RTLD_LAZY, RTLD_NOW, RTLD_GLOBAL, RTLD_LOCAL);
        #[cfg(target_os = "linux")]
        values!(dlopen, RTLD_DEEPBIND);
    }
    #[cfg(windows)]
    {
        // Node's order. libuv defines SIGHUP, SIGQUIT, SIGKILL and SIGWINCH for Windows.
        for (name, value) in [
            ("SIGHUP", 1),
            ("SIGINT", 2),
            ("SIGQUIT", 3),
            ("SIGILL", 4),
            ("SIGABRT", 22),
            ("SIGFPE", 8),
            ("SIGKILL", 9),
            ("SIGSEGV", 11),
            ("SIGTERM", 15),
            ("SIGBREAK", 21),
            ("SIGWINCH", 28),
        ] {
            signals.set(name, value)?;
        }
        // Microsoft Universal CRT errno values in Node's order, not Win32 GetLastError values.
        for (name, value) in [
            ("E2BIG", 7),
            ("EACCES", 13),
            ("EADDRINUSE", 100),
            ("EADDRNOTAVAIL", 101),
            ("EAFNOSUPPORT", 102),
            ("EAGAIN", 11),
            ("EALREADY", 103),
            ("EBADF", 9),
            ("EBADMSG", 104),
            ("EBUSY", 16),
            ("ECANCELED", 105),
            ("ECHILD", 10),
            ("ECONNABORTED", 106),
            ("ECONNREFUSED", 107),
            ("ECONNRESET", 108),
            ("EDEADLK", 36),
            ("EDESTADDRREQ", 109),
            ("EDOM", 33),
            ("EEXIST", 17),
            ("EFAULT", 14),
            ("EFBIG", 27),
            ("EHOSTUNREACH", 110),
            ("EIDRM", 111),
            ("EILSEQ", 42),
            ("EINPROGRESS", 112),
            ("EINTR", 4),
            ("EINVAL", 22),
            ("EIO", 5),
            ("EISCONN", 113),
            ("EISDIR", 21),
            ("ELOOP", 114),
            ("EMFILE", 24),
            ("EMLINK", 31),
            ("EMSGSIZE", 115),
            ("ENAMETOOLONG", 38),
            ("ENETDOWN", 116),
            ("ENETRESET", 117),
            ("ENETUNREACH", 118),
            ("ENFILE", 23),
            ("ENOBUFS", 119),
            ("ENODATA", 120),
            ("ENODEV", 19),
            ("ENOENT", 2),
            ("ENOEXEC", 8),
            ("ENOLCK", 39),
            ("ENOLINK", 121),
            ("ENOMEM", 12),
            ("ENOMSG", 122),
            ("ENOPROTOOPT", 123),
            ("ENOSPC", 28),
            ("ENOSR", 124),
            ("ENOSTR", 125),
            ("ENOSYS", 40),
            ("ENOTCONN", 126),
            ("ENOTDIR", 20),
            ("ENOTEMPTY", 41),
            ("ENOTSOCK", 128),
            ("ENOTSUP", 129),
            ("ENOTTY", 25),
            ("ENXIO", 6),
            ("EOPNOTSUPP", 130),
            ("EOVERFLOW", 132),
            ("EPERM", 1),
            ("EPIPE", 32),
            ("EPROTO", 134),
            ("EPROTONOSUPPORT", 135),
            ("EPROTOTYPE", 136),
            ("ERANGE", 34),
            ("EROFS", 30),
            ("ESPIPE", 29),
            ("ESRCH", 3),
            ("ETIME", 137),
            ("ETIMEDOUT", 138),
            ("ETXTBSY", 139),
            ("EWOULDBLOCK", 140),
            ("EXDEV", 18),
            ("WSAEINTR", 10004),
            ("WSAEBADF", 10009),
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
            ("WSAESOCKTNOSUPPORT", 10044),
            ("WSAEOPNOTSUPP", 10045),
            ("WSAEPFNOSUPPORT", 10046),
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
            ("WSAESHUTDOWN", 10058),
            ("WSAETOOMANYREFS", 10059),
            ("WSAETIMEDOUT", 10060),
            ("WSAECONNREFUSED", 10061),
            ("WSAELOOP", 10062),
            ("WSAENAMETOOLONG", 10063),
            ("WSAEHOSTDOWN", 10064),
            ("WSAEHOSTUNREACH", 10065),
            ("WSAENOTEMPTY", 10066),
            ("WSAEPROCLIM", 10067),
            ("WSAEUSERS", 10068),
            ("WSAEDQUOT", 10069),
            ("WSAESTALE", 10070),
            ("WSAEREMOTE", 10071),
            ("WSASYSNOTREADY", 10091),
            ("WSAVERNOTSUPPORTED", 10092),
            ("WSANOTINITIALISED", 10093),
            ("WSAEDISCON", 10101),
            ("WSAENOMORE", 10102),
            ("WSAECANCELLED", 10103),
            ("WSAEINVALIDPROCTABLE", 10104),
            ("WSAEINVALIDPROVIDER", 10105),
            ("WSAEPROVIDERFAILEDINIT", 10106),
            ("WSASYSCALLFAILURE", 10107),
            ("WSASERVICE_NOT_FOUND", 10108),
            ("WSATYPE_NOT_FOUND", 10109),
            ("WSA_E_NO_MORE", 10110),
            ("WSA_E_CANCELLED", 10111),
            ("WSAEREFUSED", 10112),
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
    // Node's key order. The JavaScript module gives these objects null prototypes.
    constants.set("UV_UDP_REUSEADDR", 4)?;
    constants.set("dlopen", dlopen)?;
    constants.set("errno", errno)?;
    constants.set("signals", signals)?;
    constants.set("priority", priority)?;
    Ok(constants)
}
