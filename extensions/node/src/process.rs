//! Native support for `node:process`.
//!
//! Configuration comes from the embedding application. Nothing here reads the host
//! argument list or environment, and nothing here exits the host process.

use std::time::Instant;

use tuki_core::{
    engine,
    rquickjs::{Array, Ctx, Function, Object, Result},
    scheduling, state, termination, version,
};

/// Process metadata visible to JavaScript through `process`.
///
/// Embedded runtimes start with empty arguments and an empty environment. The
/// standalone CLI fills this from the host process. Each runtime owns its copy, so
/// `process.env` changes never reach the host or another runtime.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProcessConfig {
    /// `process.argv`. Node places the executable and script path first.
    pub argv: Vec<String>,
    /// `process.argv0`, the original first argument before path resolution.
    pub argv0: String,
    /// `process.execArgv`, runtime options that preceded the script path.
    pub exec_argv: Vec<String>,
    /// `process.execPath`, the absolute path of the executable.
    pub exec_path: String,
    /// The initial `process.env` entries, in insertion order.
    pub env: Vec<(String, String)>,
}

impl ProcessConfig {
    /// The value of an environment entry. Later entries replace earlier ones.
    pub(crate) fn variable(&self, name: &str) -> Option<&str> {
        self.env
            .iter()
            .rev()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

/// The time origin for `process.uptime()` and `process.hrtime()`.
pub(crate) struct ProcessClock(Instant);

pub(crate) fn install(ctx: &Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(ProcessClock(Instant::now()))?;

        Ok(())
    })
}

fn elapsed(ctx: &Ctx<'_>) -> Result<std::time::Duration> {
    state::with_state(ctx, |state| Ok(state.get::<ProcessClock>()?.0.elapsed()))
}

fn strings<'js>(ctx: &Ctx<'js>, values: &[String]) -> Result<Array<'js>> {
    let array = Array::new(ctx.clone())?;

    for (index, value) in values.iter().enumerate() {
        array.set(index, value.as_str())?;
    }

    Ok(array)
}

#[tuki_core::op]
pub fn process_config(ctx: Ctx<'_>) -> Result<Object<'_>> {
    // Copy the configuration so no state borrow is held while creating JS values.
    let config = state::with_state(&ctx, |state| {
        Ok(state
            .get::<ProcessConfig>()
            .map(|config| config.clone())
            .unwrap_or_default())
    })?;
    let object = Object::new(ctx.clone())?;
    let env = Array::new(ctx.clone())?;

    for (index, (name, value)) in config.env.iter().enumerate() {
        env.set(index, vec![name.as_str(), value.as_str()])?;
    }

    object.set("argv", strings(&ctx, &config.argv)?)?;
    object.set("argv0", config.argv0)?;
    object.set("execArgv", strings(&ctx, &config.exec_argv)?)?;
    object.set("execPath", config.exec_path)?;
    object.set("env", env)?;
    object.set("pid", std::process::id())?;
    object.set("ppid", parent_id())?;
    object.set("platform", platform())?;
    object.set("arch", arch())?;
    object.set("tukiVersion", version::version())?;
    object.set("tukiCommitHash", version::commit_hash())?;
    object.set("quickjsVersion", engine::version())?;

    Ok(object)
}

#[tuki_core::op]
pub fn process_cwd() -> Result<String> {
    Ok(std::env::current_dir()?.to_string_lossy().into_owned())
}

/// Seconds and nanoseconds since the runtime's monotonic origin.
#[tuki_core::op]
pub fn process_hrtime(ctx: Ctx<'_>) -> Result<Vec<f64>> {
    let elapsed = elapsed(&ctx)?;

    Ok(vec![
        elapsed.as_secs() as f64,
        elapsed.subsec_nanos() as f64,
    ])
}

#[tuki_core::op]
pub fn process_uptime(ctx: Ctx<'_>) -> Result<f64> {
    Ok(elapsed(&ctx)?.as_secs_f64())
}

/// Host resident set size, then engine allocated, used, and binary bytes.
#[tuki_core::op]
pub fn process_memory_usage(ctx: Ctx<'_>) -> Result<Vec<f64>> {
    let engine = engine::memory_usage(&ctx);

    Ok(vec![
        resident_set_size()? as f64,
        engine.allocated as f64,
        engine.used as f64,
        engine.binary as f64,
    ])
}

#[tuki_core::op]
pub fn process_rss() -> Result<f64> {
    Ok(resident_set_size()? as f64)
}

#[tuki_core::op]
pub fn process_exit(ctx: Ctx<'_>, code: i32) -> Result<()> {
    Err(termination::request_exit(&ctx, code))
}

#[tuki_core::op]
pub fn process_set_exit_code(ctx: Ctx<'_>, code: Option<i32>) -> Result<()> {
    termination::set_exit_code(&ctx, code)
}

#[tuki_core::op]
pub fn queue_next_tick<'js>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    arguments: Option<Array<'js>>,
) -> Result<()> {
    scheduling::queue_tick(&ctx, callback, arguments)
}

/// Node's names for the compile-time target platform.
fn platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

/// Node's names for the compile-time target architecture.
fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "x86" => "ia32",
        "aarch64" => "arm64",
        "powerpc64" => "ppc64",
        "loongarch64" => "loong64",
        other => other,
    }
}

#[cfg(unix)]
fn parent_id() -> u32 {
    std::os::unix::process::parent_id()
}

#[cfg(windows)]
fn parent_id() -> u32 {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };

    let current = std::process::id();

    // SAFETY: The snapshot handle is checked and closed before returning. The entry
    // size field is initialized as the Toolhelp API requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);

        if snapshot == INVALID_HANDLE_VALUE {
            return 0;
        }

        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        let mut parent = 0;

        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32ProcessID == current {
                    parent = entry.th32ParentProcessID;
                    break;
                }

                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }

        CloseHandle(snapshot);

        parent
    }
}

#[cfg(not(any(unix, windows)))]
fn parent_id() -> u32 {
    0
}

#[cfg(target_os = "linux")]
fn resident_set_size() -> Result<u64> {
    let status = std::fs::read_to_string("/proc/self/status")?;
    let kilobytes = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))
        .and_then(|value| value.trim().strip_suffix("kB"))
        .and_then(|value| value.trim().parse::<u64>().ok());

    kilobytes
        .map(|kilobytes| kilobytes * 1024)
        .ok_or_else(|| unavailable("VmRSS is missing from /proc/self/status"))
}

#[cfg(target_os = "macos")]
fn resident_set_size() -> Result<u64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;

    // SAFETY: The buffer is large enough for PROC_PIDTASKINFO, and the result is only
    // read when the kernel reports that it wrote the whole structure.
    let written = unsafe {
        libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDTASKINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };

    if written != size {
        return Err(std::io::Error::last_os_error().into());
    }

    // SAFETY: proc_pidinfo wrote a complete proc_taskinfo.
    Ok(unsafe { info.assume_init() }.pti_resident_size)
}

#[cfg(windows)]
fn resident_set_size() -> Result<u64> {
    use windows_sys::Win32::System::{
        ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::GetCurrentProcess,
    };

    // SAFETY: The counters structure is sized for the call, and the pseudo-handle
    // from GetCurrentProcess needs no cleanup.
    unsafe {
        let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;

        counters.cb = size;

        if GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, size) == 0 {
            return Err(std::io::Error::last_os_error().into());
        }

        Ok(counters.WorkingSetSize as u64)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn resident_set_size() -> Result<u64> {
    Err(unavailable(
        "Resident set size is not available on this platform",
    ))
}

#[cfg(any(target_os = "linux", not(any(target_os = "macos", windows))))]
fn unavailable(message: &str) -> tuki_core::rquickjs::Error {
    std::io::Error::new(std::io::ErrorKind::Unsupported, message).into()
}
