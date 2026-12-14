//! Terminal capabilities shared by process stdio and node:tty.
use super::stdio::IoHandle;
use std::{collections::HashMap, io, time::Duration};
use tokio::sync::watch;
use tuki_core::{
    op, ops, state,
    values::{Ctx, IntoJs, NativeObject, Result, Value},
};

#[derive(Default)]
struct RawModes(HashMap<u32, platform::RawMode>);

pub fn initialize(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(RawModes::default())?;
        Ok(())
    })
}

#[op]
pub fn tty_isatty(fd: u32) -> bool {
    platform::isatty(fd)
}

#[op]
pub fn tty_size(ctx: Ctx<'_>, fd: u32) -> Result<Vec<u32>> {
    platform::size(fd)
        .map(|(columns, rows)| vec![columns, rows])
        .map_err(|error| crate::uv::throw_context(ctx, &error, "getWindowSize", None, None))
}

#[op]
pub fn tty_raw_mode(ctx: Ctx<'_>, fd: u32, enabled: bool) -> Result<()> {
    // The state owns restoration guards; dropping it restores the original mode.
    let result = state::with_state(ctx, |state| {
        let mut modes = state.get_mut::<RawModes>()?;
        let result = if enabled {
            if let std::collections::hash_map::Entry::Vacant(entry) = modes.0.entry(fd) {
                platform::RawMode::new(fd).map(|mode| {
                    entry.insert(mode);
                })
            } else {
                Ok(())
            }
        } else if let Some(mode) = modes.0.get_mut(&fd) {
            mode.restore().map(|()| {
                modes.0.remove(&fd);
            })
        } else {
            Ok(())
        };
        Ok(result)
    })?;
    result.map_err(|error| crate::uv::throw_context(ctx, &error, "setRawMode", None, None))
}

/// A resize observer is unreferenced and only exists while JS has resize listeners.
#[op]
pub fn tty_watch_size<'js>(ctx: Ctx<'js>, fd: u32, columns: u32, rows: u32) -> Result<Value<'js>> {
    let (cancel, mut cancelled) = watch::channel(false);
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            loop {
                tokio::select! {
                    biased;
                    _ = cancelled.changed() => return Ok::<Option<Vec<u32>>, io::Error>(None),
                    _ = tokio::time::sleep(Duration::from_millis(200)) => {
                        let (width, height) = platform::size(fd)?;
                        if (width, height) != (columns, rows) {
                            return Ok(Some(vec![width, height]));
                        }
                    }
                }
            }
        },
        false,
    )?;
    let handle = NativeObject::new(ctx, IoHandle { task, cancel })?;
    vec![handle.into_js(ctx)?, promise.into_js(ctx)?].into_js(ctx)
}

#[cfg(unix)]
mod platform {
    use std::{
        io,
        os::fd::{AsRawFd, FromRawFd, OwnedFd},
    };

    fn descriptor(fd: u32) -> io::Result<i32> {
        i32::try_from(fd).map_err(|_| io::Error::from_raw_os_error(libc::EBADF))
    }

    pub fn isatty(fd: u32) -> bool {
        // SAFETY: isatty only inspects the borrowed descriptor.
        descriptor(fd).is_ok_and(|fd| unsafe { libc::isatty(fd) == 1 })
    }

    pub fn size(fd: u32) -> io::Result<(u32, u32)> {
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        // SAFETY: ioctl writes a winsize into initialized storage.
        if unsafe { libc::ioctl(descriptor(fd)?, libc::TIOCGWINSZ, &mut size) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((u32::from(size.ws_col), u32::from(size.ws_row)))
    }

    pub struct RawMode {
        fd: OwnedFd,
        previous: libc::termios,
        active: bool,
    }

    impl RawMode {
        pub fn new(fd: u32) -> io::Result<Self> {
            // Duplicate the descriptor so restoration is independent of the caller
            // closing or reusing its descriptor. The original remains host-owned.
            let duplicate = unsafe { libc::fcntl(descriptor(fd)?, libc::F_DUPFD_CLOEXEC, 0) };
            if duplicate < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: fcntl returned a new owned descriptor.
            let fd = unsafe { OwnedFd::from_raw_fd(duplicate) };
            let mut previous: libc::termios = unsafe { std::mem::zeroed() };
            // SAFETY: both termios pointers are valid and fd is owned.
            if unsafe { libc::tcgetattr(fd.as_raw_fd(), &mut previous) } < 0 {
                return Err(io::Error::last_os_error());
            }
            let mut raw = previous;
            unsafe {
                libc::cfmakeraw(&mut raw);
            }
            // Input raw mode must not turn off output processing.
            raw.c_oflag = previous.c_oflag;
            if unsafe { libc::tcsetattr(fd.as_raw_fd(), libc::TCSANOW, &raw) } < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self {
                fd,
                previous,
                active: true,
            })
        }

        pub fn restore(&mut self) -> io::Result<()> {
            if self.active {
                // SAFETY: owned descriptor and saved termios remain valid.
                if unsafe { libc::tcsetattr(self.fd.as_raw_fd(), libc::TCSANOW, &self.previous) }
                    < 0
                {
                    return Err(io::Error::last_os_error());
                }
                self.active = false;
            }
            Ok(())
        }
    }

    impl Drop for RawMode {
        fn drop(&mut self) {
            let _ = self.restore();
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::io;
    use windows_sys::Win32::{
        Foundation::{HANDLE, INVALID_HANDLE_VALUE},
        System::Console::{
            CONSOLE_SCREEN_BUFFER_INFO, ENABLE_ECHO_INPUT, ENABLE_LINE_INPUT,
            ENABLE_PROCESSED_INPUT, ENABLE_VIRTUAL_TERMINAL_INPUT, GetConsoleMode,
            GetConsoleScreenBufferInfo, GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
            STD_OUTPUT_HANDLE, SetConsoleMode,
        },
    };

    fn handle(fd: u32) -> io::Result<HANDLE> {
        let id = match fd {
            0 => STD_INPUT_HANDLE,
            1 => STD_OUTPUT_HANDLE,
            2 => STD_ERROR_HANDLE,
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        };
        // SAFETY: standard console handles remain owned by the host.
        let handle = unsafe { GetStdHandle(id) };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            Err(io::Error::last_os_error())
        } else {
            Ok(handle)
        }
    }

    pub fn isatty(fd: u32) -> bool {
        let mut mode = 0;
        handle(fd).is_ok_and(|handle| unsafe { GetConsoleMode(handle, &mut mode) != 0 })
    }

    pub fn size(fd: u32) -> io::Result<(u32, u32)> {
        let mut info: CONSOLE_SCREEN_BUFFER_INFO = unsafe { std::mem::zeroed() };
        // SAFETY: info points to writable console information storage.
        if unsafe { GetConsoleScreenBufferInfo(handle(fd)?, &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((
            (i32::from(info.srWindow.Right) - i32::from(info.srWindow.Left) + 1) as u32,
            (i32::from(info.srWindow.Bottom) - i32::from(info.srWindow.Top) + 1) as u32,
        ))
    }

    pub struct RawMode {
        handle: HANDLE,
        previous: u32,
        active: bool,
    }

    impl RawMode {
        pub fn new(fd: u32) -> io::Result<Self> {
            if fd != 0 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let handle = handle(fd)?;
            let mut previous = 0;
            // SAFETY: borrowed console input handle and writable mode.
            if unsafe { GetConsoleMode(handle, &mut previous) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let raw = (previous
                & !(ENABLE_ECHO_INPUT | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT))
                | ENABLE_VIRTUAL_TERMINAL_INPUT;
            if unsafe { SetConsoleMode(handle, raw) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self {
                handle,
                previous,
                active: true,
            })
        }

        pub fn restore(&mut self) -> io::Result<()> {
            if self.active {
                if unsafe { SetConsoleMode(self.handle, self.previous) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                self.active = false;
            }
            Ok(())
        }
    }

    impl Drop for RawMode {
        fn drop(&mut self) {
            let _ = self.restore();
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod platform {
    use std::io;
    pub fn isatty(_: u32) -> bool {
        false
    }
    pub fn size(_: u32) -> io::Result<(u32, u32)> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub struct RawMode;
    impl RawMode {
        pub fn new(_: u32) -> io::Result<Self> {
            Err(io::ErrorKind::Unsupported.into())
        }
        pub fn restore(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::platform;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

    #[test]
    fn pseudo_terminal_size_and_raw_mode_restoration() {
        let mut master = -1;
        let mut slave = -1;
        let mut size = libc::winsize {
            ws_row: 30,
            ws_col: 100,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        // SAFETY: openpty initializes both descriptors and reads the requested size.
        assert_eq!(
            unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    // macOS declares this argument mutable and Linux does not.
                    &raw mut size,
                )
            },
            0
        );
        let _master = unsafe { OwnedFd::from_raw_fd(master) };
        let slave = unsafe { OwnedFd::from_raw_fd(slave) };
        let fd = slave.as_raw_fd();
        assert!(platform::isatty(fd as u32));
        assert_eq!(platform::size(fd as u32).unwrap(), (100, 30));
        let mut before: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(fd, &mut before) }, 0);
        {
            let _raw = platform::RawMode::new(fd as u32).unwrap();
            let mut current: libc::termios = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe { libc::tcgetattr(fd, &mut current) }, 0);
            assert_eq!(current.c_lflag & (libc::ICANON | libc::ECHO), 0);
        }
        let mut after: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(fd, &mut after) }, 0);
        // Restoring canonical mode can set PENDIN so the kernel retypes pending input.
        assert_eq!(
            after.c_lflag & !libc::PENDIN,
            before.c_lflag & !libc::PENDIN
        );
        assert_eq!(after.c_iflag, before.c_iflag);
        assert_eq!(after.c_oflag, before.c_oflag);
    }
}
