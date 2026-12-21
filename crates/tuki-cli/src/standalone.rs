//! Running the application that `tuki compile` embedded in this executable.
//!
//! A standalone executable passes every argument to the application, as Node's single
//! executable applications do. Configuration files and runtime flags are not read: the
//! runtime settings were fixed when the executable was built.

use std::{env, sync::Arc};

use serde::{Deserialize, Serialize};
use tuki_runtime::{
    ProcessChdir, ProcessConfig, ProcessSignalEvents, ProcessUmask, Tuki, error::TukiError,
    vfs::Vfs,
};

/// The section, segment or resource that holds the application.
pub const SECTION: &str = "tukiapp";

/// Runtime settings that `tuki compile` stores with the application.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmbeddedOptions {
    /// The runtime flags the executable reports in `process.execArgv`.
    pub exec_argv: Vec<String>,
    pub sloppy_imports: bool,
    pub expose_gc: bool,
    pub jitless: bool,
    /// The embedded project file with JSX options, below the embedded root.
    pub tsconfig_path: Option<String>,
}

/// The application embedded in this executable, if there is one.
pub fn payload() -> Option<&'static [u8]> {
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        intel_mac::payload()
    }

    #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
    {
        // A failed lookup means that the executable has no application.
        libsui::find_section(SECTION).ok().flatten()
    }
}

/// Run the embedded application and return the process exit code.
pub fn run(payload: &'static [u8]) -> i32 {
    let vfs = match Vfs::from_static(payload) {
        Ok(vfs) => Arc::new(vfs),
        Err(error) => {
            eprintln!("The embedded application cannot be read: {error}");
            return 1;
        }
    };
    let options: EmbeddedOptions = match serde_json::from_value(vfs.options().clone()) {
        Ok(options) => options,
        Err(error) => {
            eprintln!("The embedded application settings are invalid: {error}");
            return 1;
        }
    };

    if options.jitless {
        // SAFETY: No other thread has started yet. LibJS reads these variables when
        // the VM is created.
        unsafe {
            env::set_var("LIBJS_JIT", "off");
            env::set_var("LIBWASM_JIT", "off");
        }
    }

    // SAFETY: This executable owns the process and reads the host arguments only while
    // starting, before `process.title` can change them.
    unsafe { tuki_runtime::enable_host_process_title() };

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();

    match runtime {
        Ok(runtime) => runtime.block_on(execute(vfs, options)),
        Err(error) => {
            eprintln!("Failed to start the async runtime: {error}");
            1
        }
    }
}

async fn execute(vfs: Arc<Vfs>, options: EmbeddedOptions) -> i32 {
    let (argv0, exec_path) = crate::executable_paths();
    // Like Node's single executable applications, the executable stands in for the
    // script in `process.argv`.
    let argv = [exec_path.clone(), exec_path.clone()]
        .into_iter()
        .chain(
            env::args_os()
                .skip(1)
                .map(|value| value.to_string_lossy().into_owned()),
        )
        .collect();
    let config = ProcessConfig {
        argv,
        argv0,
        exec_argv: options.exec_argv,
        exec_path,
        env: crate::host_environment(&[]),
    };
    let tsconfig_path = options.tsconfig_path.map(|path| {
        let mut absolute = vfs.root().to_path_buf();

        absolute.extend(path.split('/'));
        absolute
    });
    let entrypoint = vfs.entrypoint();
    let built = tuki_runtime::builder()
        .state(config)
        .state(ProcessSignalEvents)
        .state(ProcessUmask)
        .state(ProcessChdir)
        .expose_gc(options.expose_gc)
        .sloppy_imports(options.sloppy_imports)
        .tsconfig_path(tsconfig_path)
        .vfs(Some(vfs))
        .build();
    let mut tuki: Tuki = match built {
        Ok(tuki) => tuki,
        Err(error) => {
            eprintln!("{error}");
            return 1;
        }
    };
    let result = tuki
        .execute_main_module(&entrypoint.to_string_lossy())
        .await;

    match result {
        Ok(()) => tuki.exit_code().unwrap_or(0),
        Err(TukiError::Exit(code)) => code,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

/// On Intel Macs, libsui appends the application to the executable file instead of
/// adding a section, and finds it by scanning the whole file. That would slow down
/// every start of an ordinary `tuki`, so the payload is found by its trailer instead:
/// it ends where the code signature starts, or at the end of the file.
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
mod intel_mac {
    use std::{
        fs::File,
        io::{Read, Seek, SeekFrom},
    };

    use tuki_runtime::vfs::TRAILER_LENGTH;

    const MH_MAGIC_64: u32 = 0xfeedfacf;
    const LC_CODE_SIGNATURE: u32 = 0x1d;
    /// Code signatures start at a 16-byte boundary, so up to 15 bytes of padding can
    /// follow the payload.
    const SEARCH: u64 = TRAILER_LENGTH as u64 + 16;

    fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
        Some(u32::from_le_bytes(
            bytes.get(offset..offset + 4)?.try_into().ok()?,
        ))
    }

    fn signature_offset(file: &mut File) -> Option<u64> {
        let mut header = vec![0; 64 * 1024];
        let read = file.read(&mut header).ok()?;

        header.truncate(read);

        if u32_at(&header, 0)? != MH_MAGIC_64 {
            return None;
        }

        let count = u32_at(&header, 16)?;
        let mut offset = 32;

        for _ in 0..count {
            let command = u32_at(&header, offset)?;
            let size = u32_at(&header, offset + 4)? as usize;

            if command == LC_CODE_SIGNATURE {
                return u32_at(&header, offset + 8).map(u64::from);
            }

            offset = offset.checked_add(size).filter(|_| size >= 8)?;
        }

        None
    }

    fn payload_ending_before(file: &mut File, end: u64) -> Option<&'static [u8]> {
        let start = end.checked_sub(SEARCH)?;
        let mut window = vec![0; SEARCH as usize];

        file.seek(SeekFrom::Start(start)).ok()?;
        file.read_exact(&mut window).ok()?;

        let trailer = window.windows(8).rposition(|bytes| bytes == b"TUKIEND1")?;
        let payload_end = start + trailer as u64 + 8;
        let length = u64::from_le_bytes(
            window
                .get(trailer.checked_sub(8)?..trailer)?
                .try_into()
                .ok()?,
        );
        let payload_start = payload_end.checked_sub(length)?;
        let mut payload = vec![0; usize::try_from(length).ok()?];

        file.seek(SeekFrom::Start(payload_start)).ok()?;
        file.read_exact(&mut payload).ok()?;

        // The application lives as long as the process.
        Some(Box::leak(payload.into_boxed_slice()))
    }

    pub fn payload() -> Option<&'static [u8]> {
        let mut file = File::open(std::env::current_exe().ok()?).ok()?;
        let length = file.metadata().ok()?.len();
        let signature = signature_offset(&mut file);

        signature
            .and_then(|end| payload_ending_before(&mut file, end))
            .or_else(|| payload_ending_before(&mut file, length))
    }
}
