//! `tuki run`: package.json scripts and local executables. This is a command runner, not a
//! package manager.
//!
//! By default the child process tree finds a `node` shim first on PATH. The shim is a link
//! to this executable in a temporary directory, so `#!/usr/bin/env node` launchers and
//! scripts that spawn `node` run under Tuki without an extra process or interpreter.

use std::{
    env,
    ffi::{OsStr, OsString},
    fs, io,
    path::{Path, PathBuf},
    process::{Command, ExitStatus},
};

use clap::Parser;

/// Names the shim directory of an enclosing `tuki run`, so nested runs reuse it.
const SHIM_DIRECTORY_VARIABLE: &str = "TUKI_NODE_SHIM_DIR";

#[cfg(windows)]
const NODE_SHIM_NAME: &str = "node.exe";
#[cfg(not(windows))]
const NODE_SHIM_NAME: &str = "node";

#[derive(Parser)]
#[command(
    name = "tuki run",
    about = "Run a package.json script or a node_modules/.bin executable",
    after_help = "Scripts run with node_modules/.bin from the package and its parent directories on PATH.\nUnless --no-node-shim is given, `node` on that PATH runs Tuki."
)]
struct Args {
    /// Keep `node` on PATH instead of redirecting it to Tuki
    #[arg(short = 'n', long)]
    no_node_shim: bool,

    /// Script from the nearest package.json, or an executable in node_modules/.bin
    #[arg(value_name = "SCRIPT")]
    script: String,

    /// Arguments forwarded to the script or executable
    #[arg(value_name = "ARGS")]
    args: Vec<String>,
}

/// How the child finished. A child killed by a signal is reported as that signal, so the
/// caller can terminate the same way and shells see the real cause.
pub enum Exit {
    Code(i32),
    #[cfg(unix)]
    Signal(i32),
}

/// Whether this process was started through the `node` shim, or under any other `node`
/// name. Such invocations take Node's arguments, so Tuki subcommands must not apply.
pub fn invoked_as_node() -> bool {
    let Some(program) = env::args_os().next() else {
        return false;
    };
    let Some(stem) = Path::new(&program).file_stem() else {
        return false;
    };

    if cfg!(windows) {
        stem.eq_ignore_ascii_case("node")
    } else {
        stem == "node"
    }
}

/// Parse `tuki run` options up to the script name. Everything after the name is forwarded
/// except the first `--`, which npm drops too.
fn parse(arguments: Vec<OsString>) -> Args {
    let mut script = 0;
    while script < arguments.len() {
        let argument = &arguments[script];
        if argument == "--" {
            script += 1;
            break;
        }
        if !argument.to_string_lossy().starts_with('-') {
            break;
        }
        script += 1;
    }

    let split = (script + 1).min(arguments.len());
    let mut args = Args::parse_from(
        std::iter::once(OsString::from("tuki run")).chain(arguments[..split].iter().cloned()),
    );
    let mut forwarded: Vec<OsString> = arguments[split..].to_vec();

    if let Some(separator) = forwarded.iter().position(|argument| argument == "--") {
        forwarded.remove(separator);
    }

    args.args = forwarded
        .into_iter()
        .map(|argument| {
            argument.into_string().unwrap_or_else(|argument| {
                eprintln!("Invalid UTF-8 in argument {argument:?}");
                std::process::exit(2)
            })
        })
        .collect();
    args
}

pub fn command(args: impl IntoIterator<Item = OsString>) -> Exit {
    let args = parse(args.into_iter().collect());

    match run(&args) {
        Ok(exit) => exit,
        Err(error) => {
            eprintln!("{error}");
            Exit::Code(1)
        }
    }
}

/// Exit with the child's status. A child killed by SIGINT, SIGTERM, SIGHUP or SIGQUIT
/// terminates this process with the same signal.
pub fn exit(exit: Exit) -> ! {
    match exit {
        Exit::Code(code) => std::process::exit(code),
        #[cfg(unix)]
        Exit::Signal(signal) => {
            if matches!(
                signal,
                libc::SIGINT | libc::SIGTERM | libc::SIGHUP | libc::SIGQUIT
            ) {
                // SAFETY: Restoring the default disposition and raising a signal in the
                // current process have no memory-safety requirements.
                unsafe {
                    libc::signal(signal, libc::SIG_DFL);
                    libc::raise(signal);
                }
            }
            std::process::exit(128 + signal)
        }
    }
}

fn run(args: &Args) -> Result<Exit, Box<dyn std::error::Error>> {
    let cwd = env::current_dir()?;
    let mut command = match package_script(&cwd, &args.script, &args.args)? {
        Some(command) => command,
        None => local_executable(&cwd, &args.script, &args.args)?,
    };

    let shim = if args.no_node_shim {
        command.env_remove(SHIM_DIRECTORY_VARIABLE);
        None
    } else {
        let shim = NodeShim::new()?;

        command.env(SHIM_DIRECTORY_VARIABLE, shim.directory());
        Some(shim)
    };
    let path = child_path(&command.path, shim.as_ref().map(NodeShim::directory))?;
    let status = command.spawn_and_wait(&path)?;

    // The shim must outlive the whole child process tree it serves, so it is removed only
    // after the direct child exits.
    drop(shim);

    Ok(exit_of(status))
}

/// A command and the PATH directories it needs before the inherited PATH.
struct Prepared {
    command: Command,
    path: Vec<PathBuf>,
}

impl Prepared {
    fn env(&mut self, name: &str, value: impl AsRef<OsStr>) {
        self.command.env(name, value);
    }

    fn env_remove(&mut self, name: &str) {
        self.command.env_remove(name);
    }

    fn spawn_and_wait(mut self, path: &OsStr) -> io::Result<ExitStatus> {
        self.command.env("PATH", path);

        let _signals = signals::Forwarding::install();
        let mut child = self.command.spawn()?;

        signals::forward_to(child.id());
        let status = child.wait();
        signals::forward_to(0);

        status
    }
}

fn package_directory(cwd: &Path) -> Option<PathBuf> {
    cwd.ancestors()
        .find(|directory| directory.join("package.json").is_file())
        .map(Path::to_owned)
}

/// Every existing node_modules/.bin from `start` up to the filesystem root, so a
/// workspace package also finds executables installed at the monorepo root.
fn bin_directories(start: &Path) -> Vec<PathBuf> {
    start
        .ancestors()
        .map(|directory| directory.join("node_modules").join(".bin"))
        .filter(|directory| directory.is_dir())
        .collect()
}

fn package_script(
    cwd: &Path,
    name: &str,
    args: &[String],
) -> Result<Option<Prepared>, Box<dyn std::error::Error>> {
    let Some(directory) = package_directory(cwd) else {
        return Ok(None);
    };
    let manifest = directory.join("package.json");
    let package: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
    let Some(script) = package
        .get("scripts")
        .and_then(|scripts| scripts.get(name))
        .and_then(serde_json::Value::as_str)
    else {
        return Ok(None);
    };

    let mut source = script.to_owned();
    for argument in args {
        source.push(' ');
        source.push_str(&shell_quote(argument)?);
    }

    let mut command = shell_command(&source);
    command
        .current_dir(&directory)
        .env("NODE_RUN_SCRIPT_NAME", name)
        .env("NODE_RUN_PACKAGE_JSON_PATH", &manifest);

    Ok(Some(Prepared {
        command,
        path: bin_directories(&directory),
    }))
}

fn local_executable(
    cwd: &Path,
    name: &str,
    args: &[String],
) -> Result<Prepared, Box<dyn std::error::Error>> {
    let directories = bin_directories(cwd);
    // A name with a separator could escape node_modules/.bin.
    let executable = if name.is_empty() || name.contains(['/', '\\']) {
        None
    } else {
        directories
            .iter()
            .find_map(|directory| executable_in(directory, name))
    };
    let Some(executable) = executable else {
        let place = match package_directory(cwd) {
            Some(directory) => format!("in {}", directory.join("package.json").display()),
            None => "because no package.json was found".to_owned(),
        };
        return Err(format!(
            "Missing package script {name:?} {place}, and no node_modules/.bin executable has that name"
        )
        .into());
    };

    let mut command = Command::new(executable);
    command.args(args);

    Ok(Prepared {
        command,
        path: directories,
    })
}

#[cfg(not(windows))]
fn executable_in(directory: &Path, name: &str) -> Option<PathBuf> {
    let candidate = directory.join(name);

    candidate.is_file().then_some(candidate)
}

/// npm, pnpm and Yarn install `.cmd` launchers on Windows. Native tools may install an
/// `.exe` instead.
#[cfg(windows)]
fn executable_in(directory: &Path, name: &str) -> Option<PathBuf> {
    ["exe", "cmd", "bat"]
        .iter()
        .map(|extension| directory.join(format!("{name}.{extension}")))
        .find(|candidate| candidate.is_file())
}

#[cfg(not(windows))]
fn shell_command(source: &str) -> Command {
    let mut command = Command::new("/bin/sh");

    // bash and upstream dash replace themselves with the last command of `sh -c`, but
    // Debian's dash, the /bin/sh of Debian and Ubuntu, forks it. The signals forwarded to
    // the shell would then stop at the shell and never reach the program, so a script
    // that is one plain command runs with `exec` everywhere.
    if is_single_command(source) {
        command.arg("-c").arg(format!("exec {source}"));
    } else {
        command.arg("-c").arg(source);
    }

    command
}

/// Whether `source` is one command that `exec` can run in place of the shell: no lists,
/// pipelines, compound commands, substitutions or redirections, and a first word that
/// names a program rather than a builtin, keyword or variable assignment.
#[cfg(not(windows))]
fn is_single_command(source: &str) -> bool {
    const BUILTINS: &[&str] = &[
        "!", ".", ":", "[", "{", "}", "alias", "bg", "break", "case", "cd", "command", "continue",
        "echo", "eval", "exec", "exit", "export", "false", "fg", "for", "getopts", "hash", "if",
        "jobs", "local", "printf", "pwd", "read", "readonly", "return", "set", "shift", "source",
        "test", "time", "trap", "true", "type", "umask", "unset", "until", "wait", "while",
    ];
    let source = source.trim();
    let first_word = source.split(char::is_whitespace).next().unwrap_or_default();
    let plain_word = |character: char| {
        character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '/' | '@' | '+' | '-')
    };

    if first_word.is_empty()
        || !first_word.chars().all(plain_word)
        || BUILTINS.contains(&first_word)
    {
        return false;
    }

    let mut characters = source.chars();

    while let Some(character) = characters.next() {
        match character {
            '\\' => {
                characters.next();
            }
            '\'' => {
                if !characters.any(|character| character == '\'') {
                    return false;
                }
            }
            '"' => loop {
                match characters.next() {
                    Some('\\') => {
                        characters.next();
                    }
                    Some('"') => break,
                    Some('`') | None => return false,
                    Some('$') if characters.clone().next() == Some('(') => return false,
                    Some(_) => {}
                }
            },
            ';' | '&' | '|' | '(' | ')' | '<' | '>' | '`' | '\n' | '#' => return false,
            '$' if characters.clone().next() == Some('(') => return false,
            _ => {}
        }
    }

    true
}

#[cfg(windows)]
fn shell_command(source: &str) -> Command {
    use std::os::windows::process::CommandExt;

    let mut command = Command::new("cmd.exe");
    command.args(["/d", "/v:off", "/s", "/c"]);
    command.raw_arg(format!("\"{source}\""));
    command
}

#[cfg(not(windows))]
fn shell_quote(value: &str) -> io::Result<String> {
    Ok(format!("'{}'", value.replace('\'', "'\\''")))
}

#[cfg(windows)]
fn shell_quote(value: &str) -> io::Result<String> {
    // cmd.exe expands percent variables and treats several characters as syntax even
    // within quotes. Reject ambiguous arguments rather than injecting shell syntax.
    if value.contains(['%', '!', '"', '\r', '\n', '\0']) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsupported character in Windows package-script argument",
        ));
    }
    Ok(format!("\"{value}\""))
}

fn inherited_path() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default()
}

/// The child's PATH: the shim, the command's own directories, then the inherited PATH.
/// Without a shim, the shim of an enclosing `tuki run` is left out, so `node` is the
/// system one again.
fn child_path(
    directories: &[PathBuf],
    shim: Option<&Path>,
) -> Result<OsString, env::JoinPathsError> {
    let enclosing_shim = env::var_os(SHIM_DIRECTORY_VARIABLE).map(PathBuf::from);
    let mut path: Vec<PathBuf> = shim
        .iter()
        .map(|directory| directory.to_path_buf())
        .collect();

    path.extend(directories.iter().cloned());
    path.extend(inherited_path().into_iter().filter(|directory| {
        Some(directory.as_path()) != shim && Some(directory) != enclosing_shim.as_ref()
    }));

    env::join_paths(path)
}

/// The temporary `node` shim. Dropping it removes a directory this run created.
struct NodeShim {
    directory: PathBuf,
    _owned: Option<tempfile::TempDir>,
}

impl NodeShim {
    fn new() -> io::Result<Self> {
        // A nested `tuki run` reuses the shim of the run that started it.
        if let Some(directory) = env::var_os(SHIM_DIRECTORY_VARIABLE).map(PathBuf::from)
            && directory.join(NODE_SHIM_NAME).is_file()
        {
            return Ok(Self {
                directory,
                _owned: None,
            });
        }

        // Link to the resolved executable, never to another shim or a PATH lookup, so the
        // shim cannot invoke itself.
        let executable = env::current_exe()?.canonicalize()?;
        let owned = tempfile::Builder::new().prefix("tuki-node-").tempdir()?;

        link_executable(&executable, &owned.path().join(NODE_SHIM_NAME))?;

        Ok(Self {
            directory: owned.path().to_owned(),
            _owned: Some(owned),
        })
    }

    fn directory(&self) -> &Path {
        &self.directory
    }
}

#[cfg(unix)]
fn link_executable(executable: &Path, shim: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(executable, shim)
}

/// Windows symbolic links need a privilege that most users lack. A hard link is free on
/// the same volume; otherwise the executable is copied.
#[cfg(windows)]
fn link_executable(executable: &Path, shim: &Path) -> io::Result<()> {
    if fs::hard_link(executable, shim).is_ok() {
        return Ok(());
    }

    fs::copy(executable, shim).map(|_| ())
}

#[cfg(unix)]
fn exit_of(status: ExitStatus) -> Exit {
    use std::os::unix::process::ExitStatusExt;

    match (status.code(), status.signal()) {
        (Some(code), _) => Exit::Code(code),
        (None, Some(signal)) => Exit::Signal(signal),
        (None, None) => Exit::Code(1),
    }
}

#[cfg(not(unix))]
fn exit_of(status: ExitStatus) -> Exit {
    Exit::Code(status.code().unwrap_or(1))
}

/// Keeps this process alive while the child handles interrupts, so the shim is cleaned up
/// and the child's exit status is reported.
#[cfg(unix)]
mod signals {
    use std::sync::atomic::{AtomicI32, Ordering};

    static CHILD: AtomicI32 = AtomicI32::new(0);

    // The terminal sends interrupts to the whole foreground process group, so the child
    // already receives them.
    const IGNORED: [libc::c_int; 2] = [libc::SIGINT, libc::SIGQUIT];
    // Termination requests are usually sent to this process alone.
    const FORWARDED: [libc::c_int; 2] = [libc::SIGTERM, libc::SIGHUP];

    extern "C" fn ignore(_: libc::c_int) {}

    extern "C" fn forward(signal: libc::c_int) {
        let child = CHILD.load(Ordering::Relaxed);

        if child > 0 {
            // SAFETY: kill() is async-signal-safe.
            unsafe {
                libc::kill(child, signal);
            }
        }
    }

    pub fn forward_to(child: u32) {
        CHILD.store(i32::try_from(child).unwrap_or(0), Ordering::Relaxed);
    }

    /// Handlers installed for the lifetime of the child. exec() resets caught signals to
    /// their defaults, so the child keeps the normal behavior.
    pub struct Forwarding {
        previous: Vec<(libc::c_int, libc::sigaction)>,
    }

    impl Forwarding {
        pub fn install() -> Self {
            let mut previous = Vec::new();
            let handlers = IGNORED
                .iter()
                .map(|signal| (*signal, ignore as extern "C" fn(libc::c_int)))
                .chain(
                    FORWARDED
                        .iter()
                        .map(|signal| (*signal, forward as extern "C" fn(libc::c_int))),
                );

            for (signal, handler) in handlers {
                // SAFETY: Both sigaction values are fully initialized before use, and the
                // handlers only call async-signal-safe functions.
                unsafe {
                    let mut action: libc::sigaction = std::mem::zeroed();
                    let mut old: libc::sigaction = std::mem::zeroed();

                    action.sa_sigaction = handler as libc::sighandler_t;
                    action.sa_flags = libc::SA_RESTART;
                    libc::sigemptyset(&mut action.sa_mask);

                    if libc::sigaction(signal, &action, &mut old) == 0 {
                        previous.push((signal, old));
                    }
                }
            }

            Self { previous }
        }
    }

    impl Drop for Forwarding {
        fn drop(&mut self) {
            for (signal, action) in &self.previous {
                // SAFETY: Restores a disposition that sigaction() returned earlier.
                unsafe {
                    libc::sigaction(*signal, action, std::ptr::null_mut());
                }
            }
        }
    }
}

/// Windows sends Ctrl+C and Ctrl+Break to every process attached to the console, so the
/// child receives them. This process only has to survive them.
#[cfg(windows)]
mod signals {
    use windows_sys::Win32::System::Console::{
        CTRL_BREAK_EVENT, CTRL_C_EVENT, SetConsoleCtrlHandler,
    };
    use windows_sys::core::BOOL;

    unsafe extern "system" fn survive(event: u32) -> BOOL {
        BOOL::from(event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT)
    }

    pub fn forward_to(_child: u32) {}

    /// A handler routine, unlike ignoring Ctrl+C, is not inherited by the child.
    pub struct Forwarding {
        installed: bool,
    }

    impl Forwarding {
        pub fn install() -> Self {
            // SAFETY: The handler is a valid function for the lifetime of the process.
            let installed = unsafe { SetConsoleCtrlHandler(Some(survive), 1) } != 0;

            Self { installed }
        }
    }

    impl Drop for Forwarding {
        fn drop(&mut self) {
            if self.installed {
                // SAFETY: Removes the handler installed above.
                unsafe {
                    SetConsoleCtrlHandler(Some(survive), 0);
                }
            }
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod signals {
    pub fn forward_to(_child: u32) {}

    pub struct Forwarding;

    impl Forwarding {
        pub fn install() -> Self {
            Self
        }
    }
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::is_single_command;

    #[test]
    fn single_commands_run_with_exec() {
        for source in [
            "node server.js",
            "node -e \"process.on('SIGTERM', () => process.exit(3)); console.log('ready')\"",
            "next start --port \"$PORT\"",
            "./bin/serve 'a; b' \\; c",
            "vite build '--mode=production'",
        ] {
            assert!(is_single_command(source), "{source}");
        }
    }

    #[test]
    fn other_scripts_keep_the_shell() {
        for source in [
            "",
            "exit 7",
            "cd app",
            "node run && node upgrade",
            "node a; node b",
            "node a | tee log",
            "node a &",
            "node a > log",
            "(node a)",
            "FOO=1 node a",
            "node $(which a)",
            "node \"$(which a)\"",
            "node `which a`",
            "node a\nnode b",
            "node 'unterminated",
            "node a # comment",
        ] {
            assert!(!is_single_command(source), "{source}");
        }
    }
}
