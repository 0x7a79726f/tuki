//! Subprocess transport. The Tokio supervisor owns the child and reaps it.
//! No VM values cross into native futures.
use std::{
    io,
    process::{ExitStatus, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, Command},
    sync::{Mutex, mpsc, watch},
};
use tuki_core::{
    bytes::Bytes,
    op, ops,
    scheduling::TaskId,
    values::{Ctx, Error, IntoJs, NativeObject, Promise, Result, Value},
};

type Reader = Box<dyn AsyncRead + Send + Unpin>;
struct Pipe<T> {
    value: Mutex<Option<T>>,
    closed: watch::Sender<bool>,
}
impl<T> Pipe<T> {
    fn new(value: Option<T>) -> Arc<Self> {
        Arc::new(Self {
            value: Mutex::new(value),
            closed: watch::channel(false).0,
        })
    }
    fn close(&self) {
        self.closed.send_replace(true);
        if let Ok(mut value) = self.value.try_lock() {
            value.take();
        }
    }
}
pub struct ChildHandle {
    control: mpsc::UnboundedSender<i32>,
    alive: Arc<AtomicBool>,
    stdin: Arc<Pipe<ChildStdin>>,
    stdout: Arc<Pipe<Reader>>,
    stderr: Arc<Pipe<Reader>>,
    tasks: [Option<TaskId>; 4],
    referenced: bool,
}

fn uv(ctx: Ctx<'_>, e: &io::Error, operation: &str, path: Option<&str>) -> Error {
    crate::uv::throw_context(ctx, e, operation, path, None)
}
fn stdio(mode: &str) -> io::Result<Stdio> {
    match mode {
        "pipe" => Ok(Stdio::piped()),
        "inherit" => Ok(Stdio::inherit()),
        "ignore" => Ok(Stdio::null()),
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}
fn command(
    file: &str,
    args: Vec<String>,
    cwd: Option<String>,
    env: Vec<String>,
    modes: Vec<String>,
    detached: bool,
    hide: bool,
    uid: Option<u32>,
    gid: Option<u32>,
) -> io::Result<Command> {
    if modes.len() != 3 || env.len() % 2 != 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut cmd = Command::new(file);
    cmd.args(args).env_clear();
    for pair in env.chunks_exact(2) {
        cmd.env(&pair[0], &pair[1]);
    }
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(stdio(&modes[0])?)
        .stdout(stdio(&modes[1])?)
        .stderr(stdio(&modes[2])?);
    #[cfg(unix)]
    {
        if let Some(uid) = uid {
            cmd.uid(uid);
        }
        if let Some(gid) = gid {
            cmd.gid(gid);
        }
        if detached {
            // SAFETY: setsid is async-signal-safe and the closure allocates nothing on success.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setsid() < 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
        let _ = hide;
    }
    #[cfg(windows)]
    {
        if uid.is_some() || gid.is_some() {
            return Err(io::ErrorKind::Unsupported.into());
        }
        let mut flags = 0;
        if detached {
            flags |= 0x00000200 | 0x00000008;
        } // CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS
        if hide && !detached {
            flags |= 0x08000000;
        } // CREATE_NO_WINDOW
        cmd.creation_flags(flags);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (detached, hide, uid, gid);
    }
    Ok(cmd)
}
fn signal(child: &mut Child, signal: i32) -> io::Result<()> {
    #[cfg(unix)]
    {
        let pid = child.id().ok_or(io::ErrorKind::NotFound)?;
        // Only the supervisor calls kill, while it still owns an unreaped child.
        if unsafe { libc::kill(pid as i32, signal) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        if signal == 0 {
            return Ok(());
        }
        child.start_kill()
    }
}
struct Status {
    code: Option<i32>,
    signal: Option<i32>,
    timed_out: bool,
}
impl From<ExitStatus> for Status {
    fn from(status: ExitStatus) -> Self {
        #[cfg(unix)]
        let signal = std::os::unix::process::ExitStatusExt::signal(&status);
        #[cfg(not(unix))]
        let signal = None;
        Self {
            code: status.code(),
            signal,
            timed_out: false,
        }
    }
}
impl<'js> IntoJs<'js> for Status {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        vec![
            self.code.into_js(ctx)?,
            self.signal.into_js(ctx)?,
            self.timed_out.into_js(ctx)?,
        ]
        .into_js(ctx)
    }
}
async fn supervise(
    mut child: Child,
    mut control: mpsc::UnboundedReceiver<i32>,
    alive: Arc<AtomicBool>,
    timeout: u32,
    kill_signal: i32,
) -> io::Result<Status> {
    let mut timer = Box::pin(tokio::time::sleep(Duration::from_millis(timeout as u64)));
    let mut timed = timeout == 0;
    let mut timed_out = false;
    let mut channel_open = true;
    let result = loop {
        tokio::select! {
            biased;
            result = child.wait() => break result.map(|status| { let mut status = Status::from(status); status.timed_out = timed_out; status }),
            request = control.recv(), if channel_open => match request {
                Some(number) => { let _ = signal(&mut child, number); }
                None => channel_open = false,
            },
            _ = &mut timer, if !timed => { timed = true; timed_out = true; let _ = signal(&mut child, kill_signal); }
        }
    };
    alive.store(false, Ordering::Release);
    result
}

#[op]
pub fn child_spawn<'js>(
    ctx: Ctx<'js>,
    file: String,
    args: Vec<String>,
    cwd: Option<String>,
    env: Vec<String>,
    modes: Vec<String>,
    detached: bool,
    hide: bool,
    uid: Option<u32>,
    gid: Option<u32>,
    timeout: u32,
    kill_signal: i32,
) -> Result<Value<'js>> {
    let mut cmd = command(&file, args, cwd, env, modes, detached, hide, uid, gid)
        .map_err(|e| uv(ctx, &e, "spawn", Some(&file)))?;
    let mut child = cmd.spawn().map_err(|e| uv(ctx, &e, "spawn", Some(&file)))?;
    let pid = child.id().unwrap_or(0);
    let stdin = Pipe::new(child.stdin.take());
    let stdout = Pipe::new(child.stdout.take().map(|pipe| Box::new(pipe) as Reader));
    let stderr = Pipe::new(child.stderr.take().map(|pipe| Box::new(pipe) as Reader));
    let (control, receiver) = mpsc::unbounded_channel();
    let alive = Arc::new(AtomicBool::new(true));
    let (wait, task) = ops::spawn_tracked(
        ctx,
        supervise(child, receiver, alive.clone(), timeout, kill_signal),
        true,
    )?;
    let handle = NativeObject::new(
        ctx,
        ChildHandle {
            control,
            alive,
            stdin,
            stdout,
            stderr,
            tasks: [Some(task), None, None, None],
            referenced: true,
        },
    )?;
    vec![handle.into_js(ctx)?, pid.into_js(ctx)?, wait.into_js(ctx)?].into_js(ctx)
}

#[op]
pub fn child_read<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, ChildHandle>,
    fd: u32,
    size: u32,
) -> Result<Promise<'js>> {
    let (pipe, referenced) = {
        let child = handle.borrow()?;
        (
            match fd {
                1 => child.stdout.clone(),
                2 => child.stderr.clone(),
                _ => return Err(Error::range_error("Invalid child output descriptor")),
            },
            child.referenced,
        )
    };
    let mut closed = pipe.closed.subscribe();
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let mut value = pipe.value.lock().await;
            if *closed.borrow() {
                value.take();
                return Ok::<Bytes, io::Error>(Bytes(Vec::new()));
            }
            let Some(reader) = value.as_mut() else {
                return Ok(Bytes(Vec::new()));
            };
            let mut data = vec![0; size.clamp(1, 64 * 1024) as usize];
            let result = tokio::select! {
                biased;
                _ = closed.changed() => Ok(0),
                read = reader.read(&mut data) => read,
            };
            match result {
                Ok(n) => {
                    if n == 0 {
                        value.take();
                    }
                    data.truncate(n);
                    Ok(Bytes(data))
                }
                Err(e) => {
                    value.take();
                    Err(e)
                }
            }
        },
        referenced,
    )?;
    handle.borrow_mut()?.tasks[fd as usize + 1] = Some(task);
    Ok(promise)
}
#[op]
pub fn child_write<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, ChildHandle>,
    bytes: Bytes,
) -> Result<Promise<'js>> {
    let (pipe, referenced) = {
        let child = handle.borrow()?;
        (child.stdin.clone(), child.referenced)
    };
    let mut closed = pipe.closed.subscribe();
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            let mut value = pipe.value.lock().await;
            if *closed.borrow() {
                value.take();
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            let Some(writer) = value.as_mut() else {
                return Err(io::ErrorKind::BrokenPipe.into());
            };
            let result = tokio::select! {
                biased;
                _ = closed.changed() => Err(io::ErrorKind::BrokenPipe.into()),
                result = writer.write_all(&bytes.0) => result,
            };
            if result.is_err() {
                value.take();
            }
            result
        },
        referenced,
    )?;
    handle.borrow_mut()?.tasks[1] = Some(task);
    Ok(promise)
}
#[op]
pub fn child_close_pipe(handle: NativeObject<'_, ChildHandle>, fd: u32) -> Result<()> {
    let child = handle.borrow()?;
    match fd {
        0 => child.stdin.close(),
        1 => child.stdout.close(),
        2 => child.stderr.close(),
        _ => return Err(Error::range_error("Invalid child descriptor")),
    }
    Ok(())
}
#[op]
pub fn child_kill(handle: NativeObject<'_, ChildHandle>, signal: i32) -> Result<bool> {
    let child = handle.borrow()?;
    Ok(child.alive.load(Ordering::Acquire) && child.control.send(signal).is_ok())
}
#[op]
pub fn child_ref(
    ctx: Ctx<'_>,
    handle: NativeObject<'_, ChildHandle>,
    referenced: bool,
) -> Result<()> {
    let mut child = handle.borrow_mut()?;
    child.referenced = referenced;
    for task in child.tasks.into_iter().flatten() {
        ops::set_referenced(ctx, task, referenced)?;
    }
    Ok(())
}

struct SyncResult {
    pid: u32,
    status: Option<Status>,
    stdout: Option<Bytes>,
    stderr: Option<Bytes>,
    error: Option<String>,
}
impl<'js> IntoJs<'js> for SyncResult {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let (code, signal) = self.status.map(|s| (s.code, s.signal)).unwrap_or_default();
        vec![
            self.pid.into_js(ctx)?,
            code.into_js(ctx)?,
            signal.into_js(ctx)?,
            self.stdout.into_js(ctx)?,
            self.stderr.into_js(ctx)?,
            self.error.into_js(ctx)?,
        ]
        .into_js(ctx)
    }
}
async fn next_read<R: AsyncRead + Unpin>(
    reader: &mut Option<R>,
    buf: &mut [u8],
) -> io::Result<usize> {
    match reader {
        Some(reader) => reader.read(buf).await,
        None => std::future::pending().await,
    }
}
async fn capture(
    mut child: Child,
    input: Bytes,
    timeout: u32,
    kill_signal: i32,
    max: u32,
) -> io::Result<SyncResult> {
    let pid = child.id().unwrap_or(0);
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let mut out = stdout.as_ref().map(|_| Vec::new());
    let mut err = stderr.as_ref().map(|_| Vec::new());
    let mut stdin = child.stdin.take();
    let writer = tokio::spawn(async move {
        if let Some(stdin) = stdin.as_mut() {
            let _ = stdin.write_all(&input.0).await;
        }
    });
    let mut status = None;
    let mut failure = None;
    let mut a = [0u8; 8192];
    let mut b = [0u8; 8192];
    let timer = tokio::time::sleep(Duration::from_millis(timeout as u64));
    tokio::pin!(timer);
    while status.is_none() || stdout.is_some() || stderr.is_some() {
        tokio::select! {
            result = child.wait(), if status.is_none() => { status = Some(Status::from(result?)); }
            result = next_read(&mut stdout, &mut a) => {
                let n = result?;
                if n == 0 { stdout = None; }
                else if let Some(out) = &mut out {
                    let room = (max as usize).saturating_sub(out.len());
                    out.extend_from_slice(&a[..n.min(room)]);
                    if n > room { failure = Some("ENOBUFS".into()); break; }
                }
            }
            result = next_read(&mut stderr, &mut b) => {
                let n = result?;
                if n == 0 { stderr = None; }
                else if let Some(err) = &mut err {
                    let room = (max as usize).saturating_sub(err.len());
                    err.extend_from_slice(&b[..n.min(room)]);
                    if n > room { failure = Some("ENOBUFS".into()); break; }
                }
            }
            _ = &mut timer, if timeout != 0 => { failure = Some("ETIMEDOUT".into()); break; }
        }
    }
    if failure.is_some() && status.is_none() {
        let _ = signal(&mut child, kill_signal);
        // Closing parent pipe ends prevents a child blocked on full output from
        // stalling the wait solely because capture has stopped.
        drop(stdout.take());
        drop(stderr.take());
        writer.abort();
        // Match blocking Node semantics: wait for the child even after signaling.
        status = Some(Status::from(child.wait().await?));
    }
    writer.abort();
    Ok(SyncResult {
        pid,
        status,
        stdout: out.map(Bytes),
        stderr: err.map(Bytes),
        error: failure,
    })
}
#[op]
pub fn child_spawn_sync<'js>(
    ctx: Ctx<'js>,
    file: String,
    args: Vec<String>,
    cwd: Option<String>,
    env: Vec<String>,
    modes: Vec<String>,
    detached: bool,
    hide: bool,
    uid: Option<u32>,
    gid: Option<u32>,
    timeout: u32,
    kill_signal: i32,
    input: Bytes,
    max: u32,
) -> Result<Value<'js>> {
    // A separate runtime avoids nesting block_on inside Tuki's Tokio runtime.
    let path = file.clone();
    let worker = std::thread::spawn(move || -> io::Result<SyncResult> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        runtime.block_on(async move {
            let mut cmd = command(&file, args, cwd, env, modes, detached, hide, uid, gid)?;
            let child = cmd.spawn()?;
            capture(child, input, timeout, kill_signal, max).await
        })
    });
    let result = worker
        .join()
        .map_err(|_| Error::message("spawnSync worker panicked"))?
        .map_err(|e| uv(ctx, &e, "spawnSync", Some(&path)))?;
    result.into_js(ctx)
}
