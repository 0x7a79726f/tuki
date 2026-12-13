//! Host-owned standard descriptors. Reads are scheduled only on demand.
use std::io::{self, IsTerminal, Write};
use tokio::sync::watch;
use tuki_core::{
    bytes::Bytes,
    op, ops,
    scheduling::TaskId,
    values::{Ctx, IntoJs, NativeObject, Result, Value},
};

pub struct ReadHandle {
    pub(super) task: TaskId,
    pub(super) cancel: watch::Sender<bool>,
}

#[op]
pub fn stdio_is_terminal(fd: u32) -> bool {
    match fd {
        0 => io::stdin().is_terminal(),
        1 => io::stdout().is_terminal(),
        2 => io::stderr().is_terminal(),
        _ => false,
    }
}

#[op]
pub fn stdio_write(ctx: Ctx<'_>, fd: u32, bytes: Bytes) -> Result<()> {
    fn write(mut output: impl Write, bytes: &[u8]) -> io::Result<()> {
        output.write_all(bytes)?;
        output.flush()
    }
    let result = match fd {
        1 => write(io::stdout().lock(), &bytes.0),
        2 => write(io::stderr().lock(), &bytes.0),
        _ => platform::write(fd, &bytes.0),
    };
    result.map_err(|error| crate::uv::throw_context(ctx, &error, "write", None, None))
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
    let handle = NativeObject::new(ctx, ReadHandle { task, cancel })?;
    vec![handle.into_js(ctx)?, promise.into_js(ctx)?].into_js(ctx)
}

#[op]
pub fn stdio_read_ref(
    ctx: Ctx<'_>,
    handle: NativeObject<'_, ReadHandle>,
    referenced: bool,
) -> Result<()> {
    ops::set_referenced(ctx, handle.borrow()?.task, referenced)
}

#[op]
pub fn stdio_read_cancel(ctx: Ctx<'_>, handle: NativeObject<'_, ReadHandle>) -> Result<()> {
    let handle = handle.borrow()?;
    handle.cancel.send_replace(true);
    ops::set_referenced(ctx, handle.task, false)
}

#[cfg(unix)]
mod platform {
    use std::{
        io,
        os::{
            fd::{AsRawFd, FromRawFd, OwnedFd},
            unix::net::UnixStream,
        },
    };

    pub fn write(fd: u32, mut bytes: &[u8]) -> io::Result<()> {
        let fd = i32::try_from(fd).map_err(|_| io::Error::from_raw_os_error(libc::EBADF))?;
        while !bytes.is_empty() {
            // SAFETY: fd is borrowed and bytes remains valid throughout the write.
            let count = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
            if count < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error);
            }
            if count == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            bytes = &bytes[count as usize..];
        }
        Ok(())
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
    use std::{io, os::windows::io::AsRawHandle, thread, time::Duration};
    use tokio::sync::oneshot;
    use windows_sys::Win32::{
        Foundation::{ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, INVALID_HANDLE_VALUE},
        Storage::FileSystem::ReadFile,
        System::{
            Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
            IO::CancelSynchronousIo,
        },
    };

    pub fn write(_: u32, _: &[u8]) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Only standard output descriptors are supported on Windows",
        ))
    }

    // A blocking console read on Tokio's blocking pool can prevent shutdown.
    // A dedicated worker has no VM state and its OS read can be cancelled.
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
            // Retry briefly in case cancellation precedes ReadFile. A device
            // that does not support cancellation must not stall VM shutdown.
            let _ = thread::Builder::new()
                .name("tuki-stdin-cancel".into())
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
    use std::io;
    pub fn write(_: u32, _: &[u8]) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub async fn read(_: u32, _: usize) -> io::Result<Vec<u8>> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "stdin is not supported on this platform",
        ))
    }
}
