//! Host-owned standard descriptors. Reads are scheduled only on demand.
use std::{
    fs::File,
    io::{self, IsTerminal, Write},
};
use tokio::sync::watch;
use tuki_core::{
    bytes::Bytes,
    op, ops,
    scheduling::TaskId,
    stdio::{self, StdioStream},
    values::{Ctx, IntoJs, NativeObject, Result, Value},
};

pub struct IoHandle {
    pub(super) task: TaskId,
    pub(super) cancel: watch::Sender<bool>,
}

#[op]
pub fn stdio_is_terminal(ctx: Ctx<'_>, fd: u32) -> bool {
    if StdioStream::from_fd(fd).is_some() && stdio::redirected(ctx).is_some() {
        return false;
    }

    match fd {
        0 => io::stdin().is_terminal(),
        1 => io::stdout().is_terminal(),
        2 => io::stderr().is_terminal(),
        _ => false,
    }
}

struct WriteResult(io::Result<()>);

impl<'js> IntoJs<'js> for WriteResult {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        match self.0 {
            Ok(()) => ().into_js(ctx),
            Err(error) => crate::uv::context(ctx, &error, "write", None, None)?.into_js(ctx),
        }
    }
}

/// Writes a chunk to a standard stream. Pipes and sockets complete asynchronously
/// unless `blocking` is set, which `_handle.setBlocking(true)` does so that output is
/// not lost when the process exits.
#[op]
pub fn stdio_write<'js>(
    ctx: Ctx<'js>,
    fd: u32,
    bytes: Bytes,
    blocking: bool,
) -> Result<Value<'js>> {
    if let Some(stream) = StdioStream::from_fd(fd)
        && let Some(redirect) = stdio::redirected(ctx)
    {
        redirect.write(stream, &bytes.0);

        return ().into_js(ctx);
    }

    let write = || -> io::Result<Option<(File, usize)>> {
        let mut output = platform::duplicate_output(fd)?;
        if platform::synchronous(&output)? {
            output.write_all(&bytes.0).map_err(platform::write_error)?;
            return Ok(None);
        }
        if blocking {
            platform::write_blocking(output, &bytes.0)?;
            return Ok(None);
        }
        let written = platform::try_write(&output, &bytes.0)?;
        Ok((written < bytes.0.len()).then_some((output, written)))
    };
    let Some((output, written)) =
        write().map_err(|error| crate::uv::throw_context(ctx, &error, "write", None, None))?
    else {
        return ().into_js(ctx);
    };

    let (cancel, mut cancelled) = watch::channel(false);
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let result = tokio::select! {
                biased;
                _ = cancelled.changed() => Err(io::ErrorKind::Interrupted.into()),
                result = platform::write_remaining(output, bytes.0, written) => result,
            };
            Ok::<_, io::Error>(WriteResult(result))
        },
        true,
    )?;
    let handle = NativeObject::new(ctx, IoHandle { task, cancel })?;
    vec![handle.into_js(ctx)?, promise.into_js(ctx)?].into_js(ctx)
}

#[op]
pub fn stdio_read<'js>(ctx: Ctx<'js>, fd: u32, size: u32, referenced: bool) -> Result<Value<'js>> {
    let size = size.clamp(1, 64 * 1024) as usize;
    let (cancel, mut cancelled) = watch::channel(false);
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            if *cancelled.borrow() {
                return Ok::<Option<Bytes>, io::Error>(None);
            }
            tokio::select! {
                biased;
                _ = cancelled.changed() => Ok(None),
                result = platform::read(fd, size) => result.map(|bytes| Some(Bytes(bytes))),
            }
        },
        referenced,
    )?;
    let handle = NativeObject::new(ctx, IoHandle { task, cancel })?;
    vec![handle.into_js(ctx)?, promise.into_js(ctx)?].into_js(ctx)
}

#[op]
pub fn stdio_ref(ctx: Ctx<'_>, handle: NativeObject<'_, IoHandle>, referenced: bool) -> Result<()> {
    ops::set_referenced(ctx, handle.borrow()?.task, referenced)
}

#[op]
pub fn stdio_cancel(ctx: Ctx<'_>, handle: NativeObject<'_, IoHandle>) -> Result<()> {
    let handle = handle.borrow()?;
    handle.cancel.send_replace(true);
    ops::set_referenced(ctx, handle.task, false)
}

#[cfg(unix)]
mod platform {
    use std::{
        fs::File,
        io,
        os::{
            fd::{AsRawFd, FromRawFd, OwnedFd},
            unix::{fs::FileTypeExt, net::UnixStream},
        },
    };

    pub fn duplicate_output(fd: u32) -> io::Result<File> {
        if fd <= 2 {
            return crate::descriptor::standard(fd);
        }
        let fd = i32::try_from(fd).map_err(|_| io::Error::from_raw_os_error(libc::EBADF))?;
        // SAFETY: fcntl checks and duplicates a borrowed descriptor without changing flags.
        let duplicate = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
        if duplicate < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: fcntl returned a new descriptor, owned by this File.
        Ok(unsafe { File::from_raw_fd(duplicate) })
    }

    pub fn write_error(error: io::Error) -> io::Error {
        error
    }

    pub fn synchronous(output: &File) -> io::Result<bool> {
        let kind = output.metadata()?.file_type();
        Ok(!kind.is_fifo() && !kind.is_socket())
    }

    fn write_once(fd: i32, bytes: &[u8], socket: bool) -> io::Result<usize> {
        // Socket writes must not block, even if another writer consumes readiness.
        // Pipes use at most PIPE_BUF after poll reports space. Embedders must
        // serialize writes to a shared pipe, just as they coordinate stdin reads.
        let count = unsafe {
            if socket {
                // SAFETY: fd is borrowed and bytes is valid for this call.
                libc::send(fd, bytes.as_ptr().cast(), bytes.len(), libc::MSG_DONTWAIT)
            } else {
                // SAFETY: the borrowed pipe is writable and bytes remains valid.
                libc::write(fd, bytes.as_ptr().cast(), bytes.len().min(libc::PIPE_BUF))
            }
        };
        if count < 0 {
            return Err(io::Error::last_os_error());
        }
        if count == 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
        Ok(count as usize)
    }

    pub fn try_write(output: &File, bytes: &[u8]) -> io::Result<usize> {
        let socket = output.metadata()?.file_type().is_socket();
        let mut written = 0;
        while written < bytes.len().min(64 * 1024) {
            let mut descriptor = libc::pollfd {
                fd: output.as_raw_fd(),
                events: libc::POLLOUT,
                revents: 0,
            };
            // SAFETY: descriptor is initialized and poll only borrows its fd.
            let ready = unsafe { libc::poll(&mut descriptor, 1, 0) };
            if ready == 0 {
                break;
            }
            if ready < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error);
            }
            match write_once(
                output.as_raw_fd(),
                &bytes[written..bytes.len().min(64 * 1024)],
                socket,
            ) {
                Ok(count) => written += count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
                Err(error) => return Err(error),
            }
        }
        Ok(written)
    }

    fn write_ready(
        output: File,
        cancelled: UnixStream,
        bytes: Vec<u8>,
        mut written: usize,
    ) -> io::Result<()> {
        let mut descriptors = [
            libc::pollfd {
                fd: output.as_raw_fd(),
                events: libc::POLLOUT,
                revents: 0,
            },
            libc::pollfd {
                fd: cancelled.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        while written < bytes.len() {
            // SAFETY: both descriptors are owned by this worker and initialized.
            let ready = unsafe { libc::poll(descriptors.as_mut_ptr(), 2, -1) };
            if ready < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error);
            }
            if descriptors[1].revents != 0 {
                return Err(io::ErrorKind::Interrupted.into());
            }
            written += try_write(&output, &bytes[written..])?;
        }
        Ok(())
    }

    /// Write everything, waiting for the reader whenever the pipe is full.
    pub fn write_blocking(output: File, bytes: &[u8]) -> io::Result<()> {
        let mut written = try_write(&output, bytes)?;
        while written < bytes.len() {
            let mut descriptor = libc::pollfd {
                fd: output.as_raw_fd(),
                events: libc::POLLOUT,
                revents: 0,
            };
            // SAFETY: descriptor is initialized and poll only borrows its fd.
            let ready = unsafe { libc::poll(&mut descriptor, 1, -1) };
            if ready < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error);
            }
            written += try_write(&output, &bytes[written..])?;
        }
        Ok(())
    }

    pub async fn write_remaining(output: File, bytes: Vec<u8>, written: usize) -> io::Result<()> {
        let (cancel, cancelled) = UnixStream::pair()?;
        let worker =
            tokio::task::spawn_blocking(move || write_ready(output, cancelled, bytes, written));
        let result = worker.await.map_err(io::Error::other)?;
        // Cancellation drops the socket and wakes a worker blocked in poll.
        drop(cancel);
        result
    }

    fn read_ready(fd: OwnedFd, cancelled: UnixStream, size: usize) -> io::Result<Vec<u8>> {
        let mut bytes = vec![0; size];
        let mut descriptors = [
            libc::pollfd {
                fd: fd.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: cancelled.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        loop {
            // A closed cancellation socket wakes the blocking worker immediately.
            // Host descriptor flags stay unchanged, and Tokio never blocks on stdin.
            // SAFETY: descriptors contains two initialized, owned descriptors.
            let ready = unsafe { libc::poll(descriptors.as_mut_ptr(), 2, -1) };
            if ready < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error);
            }
            if descriptors[1].revents != 0 {
                return Err(io::ErrorKind::Interrupted.into());
            }
            if descriptors[0].revents & libc::POLLNVAL != 0 {
                return Err(io::Error::from_raw_os_error(libc::EBADF));
            }
            // The embedder must coordinate other readers of its host descriptor.
            // SAFETY: bytes is writable for its length and fd is owned by this worker.
            let count =
                unsafe { libc::read(fd.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) };
            if count >= 0 {
                bytes.truncate(count as usize);
                return Ok(bytes);
            }
            let error = io::Error::last_os_error();
            if !matches!(
                error.kind(),
                io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
            ) {
                return Err(error);
            }
        }
    }

    pub async fn read(fd: u32, size: usize) -> io::Result<Vec<u8>> {
        let fd = i32::try_from(fd).map_err(|_| io::Error::from_raw_os_error(libc::EBADF))?;
        // SAFETY: fcntl duplicates the borrowed host descriptor without changing its flags.
        let duplicate = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
        if duplicate < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: fcntl returned a new descriptor owned by this read.
        let fd = unsafe { OwnedFd::from_raw_fd(duplicate) };
        let (cancel, cancelled) = UnixStream::pair()?;
        let worker = tokio::task::spawn_blocking(move || read_ready(fd, cancelled, size));
        let result = worker.await.map_err(io::Error::other)?;
        // Dropping this future also drops cancel and wakes a still-pending worker.
        drop(cancel);
        result
    }
}

#[cfg(windows)]
mod platform {
    use std::{
        fs::File,
        io::{self, IsTerminal},
        os::windows::io::AsRawHandle,
        thread,
        time::Duration,
    };
    use tokio::sync::oneshot;
    use windows_sys::Win32::{
        Foundation::{
            ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_NO_DATA, ERROR_PIPE_NOT_CONNECTED,
            INVALID_HANDLE_VALUE,
        },
        Storage::FileSystem::ReadFile,
        System::{
            Console::{
                GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, WriteConsoleW,
            },
            IO::CancelSynchronousIo,
        },
    };

    pub fn duplicate_output(fd: u32) -> io::Result<File> {
        crate::descriptor::standard(fd)
    }

    /// libuv reports a closed reader as EPIPE for writes, unlike its general error mapping.
    pub fn write_error(error: io::Error) -> io::Error {
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_BROKEN_PIPE | ERROR_NO_DATA) => {
                io::Error::from_raw_os_error(ERROR_PIPE_NOT_CONNECTED as i32)
            }
            _ => error,
        }
    }

    pub fn synchronous(output: &File) -> io::Result<bool> {
        Ok(!output.is_terminal())
    }

    pub fn try_write(_: &File, _: &[u8]) -> io::Result<usize> {
        // Windows terminals write asynchronously; files and pipes write inline.
        Ok(0)
    }

    pub fn write_blocking(output: File, bytes: &[u8]) -> io::Result<()> {
        write_console(output, bytes)
    }

    pub async fn write_remaining(output: File, bytes: Vec<u8>, written: usize) -> io::Result<()> {
        let (send, receive) = oneshot::channel();
        let worker = thread::Builder::new()
            .name("tuki-stdio-write".into())
            .spawn(move || {
                let result = write_console(output, &bytes[written..]);
                let _ = send.send(result);
            })?;
        let mut worker = Worker(Some(worker));
        let result = receive
            .await
            .map_err(|_| io::Error::other("stdio worker stopped"))?;
        if let Some(worker) = worker.0.take() {
            let _ = worker.join();
        }
        result
    }

    fn write_console(output: File, bytes: &[u8]) -> io::Result<()> {
        let text: Vec<u16> = String::from_utf8_lossy(bytes).encode_utf16().collect();
        let mut written = 0;
        while written < text.len() {
            let mut length = (text.len() - written).min(8192);
            if (0xd800..=0xdbff).contains(&text[written + length - 1]) {
                length -= 1;
            }
            let mut count = 0;
            // Use the duplicated console handle directly. Holding Rust's global stdout
            // lock here would make process::exit wait for an asynchronous console write.
            // SAFETY: output owns the handle and text is valid for length UTF-16 units.
            let success = unsafe {
                WriteConsoleW(
                    output.as_raw_handle().cast(),
                    text[written..].as_ptr(),
                    length as u32,
                    &mut count,
                    std::ptr::null(),
                )
            };
            if success == 0 {
                return Err(io::Error::last_os_error());
            }
            if count == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            written += count as usize;
        }
        Ok(())
    }

    // Blocking console I/O on Tokio's blocking pool can prevent shutdown.
    // A dedicated worker has no VM state and its OS I/O can be cancelled.
    struct Worker(Option<thread::JoinHandle<()>>);

    impl Drop for Worker {
        fn drop(&mut self) {
            let Some(worker) = self.0.take() else {
                return;
            };
            if worker.is_finished() {
                let _ = worker.join();
                return;
            }
            // Retry briefly in case cancellation precedes the OS call. A device
            // that does not support cancellation must not stall VM shutdown.
            let _ = thread::Builder::new()
                .name("tuki-stdio-cancel".into())
                .spawn(move || {
                    for _ in 0..100 {
                        if worker.is_finished() {
                            let _ = worker.join();
                            return;
                        }
                        // SAFETY: the join handle owns the thread handle.
                        unsafe {
                            CancelSynchronousIo(worker.as_raw_handle().cast());
                        }
                        thread::sleep(Duration::from_millis(10));
                    }
                });
        }
    }

    fn read_once(fd: u32, size: usize) -> io::Result<Vec<u8>> {
        let mut bytes = vec![0u8; size];
        let mut count = 0u32;
        // SAFETY: standard handle is borrowed; the buffer is valid for size bytes.
        let success = unsafe {
            let handle = GetStdHandle(match fd {
                0 => STD_INPUT_HANDLE,
                1 => STD_OUTPUT_HANDLE,
                2 => STD_ERROR_HANDLE,
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "Unsupported Windows descriptor",
                    ));
                }
            });
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            ReadFile(
                handle,
                bytes.as_mut_ptr(),
                size as u32,
                &mut count,
                std::ptr::null_mut(),
            )
        };
        if success == 0 {
            let error = io::Error::last_os_error();
            if matches!(error.raw_os_error(), Some(code) if code == ERROR_BROKEN_PIPE as i32 || code == ERROR_HANDLE_EOF as i32)
            {
                return Ok(Vec::new());
            }
            return Err(error);
        }
        bytes.truncate(count as usize);
        Ok(bytes)
    }

    pub async fn read(fd: u32, size: usize) -> io::Result<Vec<u8>> {
        let (send, receive) = oneshot::channel();
        let worker = thread::Builder::new()
            .name("tuki-stdin".into())
            .spawn(move || {
                let _ = send.send(read_once(fd, size));
            })?;
        let mut worker = Worker(Some(worker));
        let result = receive
            .await
            .map_err(|_| io::Error::other("stdin worker stopped"))?;
        if let Some(worker) = worker.0.take() {
            let _ = worker.join();
        }
        result
    }
}

#[cfg(not(any(unix, windows)))]
mod platform {
    use std::{fs::File, io};

    pub fn duplicate_output(fd: u32) -> io::Result<File> {
        crate::descriptor::standard(fd)
    }

    pub fn write_error(error: io::Error) -> io::Error {
        error
    }

    pub fn synchronous(_: &File) -> io::Result<bool> {
        Ok(true)
    }

    pub fn try_write(_: &File, _: &[u8]) -> io::Result<usize> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub fn write_blocking(_: File, _: &[u8]) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub async fn write_remaining(_: File, _: Vec<u8>, _: usize) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub async fn read(_: u32, _: usize) -> io::Result<Vec<u8>> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "stdin is not supported on this platform",
        ))
    }
}
