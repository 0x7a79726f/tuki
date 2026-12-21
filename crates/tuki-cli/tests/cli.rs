use std::{
    ffi::OsStr,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

struct Script(PathBuf);

impl Script {
    fn new(source: &str) -> Self {
        Self::with_extension(source, "mjs")
    }

    fn with_extension(source: &str, extension: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);

        loop {
            let directory = std::env::temp_dir().join(format!(
                "tuki-cli-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));

            match fs::create_dir(&directory) {
                Ok(()) => {
                    let path = directory.join(format!("main.{extension}"));
                    fs::write(&path, source).unwrap();
                    return Self(path);
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("Cannot create CLI fixture: {error}"),
            }
        }
    }

    fn run(&self) -> Output {
        execute(env!("CARGO_BIN_EXE_tuki"), &self.0)
    }
}

impl Drop for Script {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.0.parent().unwrap());
    }
}

fn execute(binary: impl AsRef<OsStr>, path: &Path) -> Output {
    execute_with_arguments(binary, path, &[])
}

fn execute_with_arguments(binary: impl AsRef<OsStr>, path: &Path, arguments: &[&str]) -> Output {
    execute_with_input(binary, path, arguments, None)
}

fn execute_with_input(
    binary: impl AsRef<OsStr>,
    path: &Path,
    arguments: &[&str],
    input: Option<&[u8]>,
) -> Output {
    let mut command = Command::new(binary);
    command.arg(path).args(arguments);

    execute_command_with_input(command, input)
}

fn execute_command_with_input(mut command: Command, input: Option<&[u8]>) -> Output {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command.spawn().unwrap();
    if let Some(input) = input {
        child.stdin.take().unwrap().write_all(input).unwrap();
    }
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let capture = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            pipe.read_to_end(&mut bytes).unwrap();
            bytes
        })
    };
    let stdout = capture(Box::new(stdout));
    let stderr = capture(Box::new(stderr));
    let deadline = Instant::now() + Duration::from_secs(5);

    loop {
        if child.try_wait().unwrap().is_some() {
            return Output {
                status: child.wait().unwrap(),
                stdout: stdout.join().unwrap(),
                stderr: stderr.join().unwrap(),
            };
        }

        if Instant::now() >= deadline {
            child.kill().unwrap();
            let status = child.wait().unwrap();
            let stdout = stdout.join().unwrap();
            let stderr = stderr.join().unwrap();
            panic!("CLI did not terminate: {status:?}, stdout={stdout:?}, stderr={stderr:?}");
        }

        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn bare_invocation_starts_repl_and_serializes_awaited_commands() {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command.env("NO_COLOR", "1").env_remove("FORCE_COLOR");
    let output = execute_command_with_input(
        command,
        Some(b"1 + 2\nlet count = await Promise.resolve(4)\ncount + 1\n.exit\nthrow new Error('unreachable')\n"),
    );

    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n"),
        "> 3\n> undefined\n> 5\n> ",
    );
}

#[test]
fn cli_repl_exposes_lazy_builtin_module_globals() {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command.env("NO_COLOR", "1").env_remove("FORCE_COLOR");
    let output = execute_command_with_input(
        command,
        Some(b"fs === require('node:fs')\npath === require('node:path')\n.exit\n"),
    );

    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n"),
        "> true\n> true\n> ",
    );
}

#[test]
fn repl_without_a_file_preserves_runtime_flags_and_preloads() {
    let preload = Script::with_extension("globalThis.preloadedReplValue = 40;", "cjs");
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command
        .args(["--expose-gc", "--jitless", "--require"])
        .arg(&preload.0)
        .env("NO_COLOR", "1")
        .env_remove("FORCE_COLOR");
    let output = execute_command_with_input(
        command,
        Some(b"preloadedReplValue + 2\ntypeof gc\nprocess.argv.length\nprocess.execArgv.includes('--jitless')\n.exit\n"),
    );

    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n"),
        "> 42\n> 'function'\n> 1\n> true\n> ",
    );
}

#[cfg(feature = "typescript")]
#[test]
fn cli_repl_accepts_typescript_annotations() {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command.env("NO_COLOR", "1").env_remove("FORCE_COLOR");
    let output = execute_command_with_input(
        command,
        Some(b"const value: number = await Promise.resolve(7)\nvalue\n.exit\n"),
    );

    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n"),
        "> undefined\n> 7\n> ",
    );
}

#[test]
fn extensionless_package_launchers_execute_with_shebangs() {
    let fixture = Script::new("");
    let package = fixture
        .0
        .parent()
        .unwrap()
        .join("node_modules")
        .join(".pnpm")
        .join("package@7.0.2")
        .join("node_modules")
        .join("package");
    let bin = package.join("bin");
    let lib = package.join("lib");
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&lib).unwrap();
    let launcher = bin.join("tsc");

    for (package_type, launcher_source, target_source) in [
        (
            "module",
            "#!/usr/bin/env node\nimport '../lib/tsc.js';\n",
            "console.log(JSON.stringify(process.argv.slice(2)));",
        ),
        (
            "commonjs",
            "#!/usr/bin/env node\nrequire('../lib/tsc.js');\n",
            "console.log(JSON.stringify(process.argv.slice(2)));",
        ),
    ] {
        fs::write(
            package.join("package.json"),
            format!(r#"{{"type":"{package_type}"}}"#),
        )
        .unwrap();
        fs::write(&launcher, launcher_source).unwrap();
        fs::write(lib.join("tsc.js"), target_source).unwrap();
        let output = execute_with_arguments(env!("CARGO_BIN_EXE_tuki"), &launcher, &["--help"]);
        assert!(output.status.success(), "{package_type}: {output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "[\"--help\"]\n");
    }
}

#[test]
fn extensionless_sources_without_package_type_use_syntax_detection() {
    let fixture = Script::new("");
    let launcher = fixture.0.parent().unwrap().join("launcher");
    for source in [
        "#!/usr/bin/env node\nexport {}; console.log('ok');",
        "#!/usr/bin/env node\nmodule.exports = {}; console.log('ok');",
    ] {
        fs::write(&launcher, source).unwrap();
        let output = execute(env!("CARGO_BIN_EXE_tuki"), &launcher);
        assert!(output.status.success(), "{output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "ok\n");
    }
}

#[test]
fn jitless_executes_script() {
    let script = Script::new("console.log(6 * 7);");
    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--jitless")
        .arg(&script.0)
        .output()
        .unwrap();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout), "42\n");
    assert!(output.stderr.is_empty(), "{output:?}");
}

#[test]
fn runs_modules_and_waits_for_unawaited_host_work() {
    let output = Script::new(
        r#"
            import { setTimeout } from 'node:timers/promises';
            console.log(await setTimeout(1, 'awaited'));
            globalThis.setImmediate(() => console.log('unawaited'));
        "#,
    )
    .run();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "awaited\nunawaited\n"
    );

    assert!(output.stderr.is_empty());
}

#[test]
fn synchronous_console_dialogs_read_piped_input_and_handle_eof() {
    let script = Script::new(
        r#"
            const name = prompt('Name?', 'default');
            const fallback = prompt('Empty?', 'fallback');
            const yes = confirm('Continue?');
            const no = confirm('Again?');
            alert('Done');
            const eof = prompt('EOF?');
            const eofConfirm = confirm('EOF?');
            console.log(JSON.stringify([name, fallback, yes, no, eof, eofConfirm]));
        "#,
    );
    let output = execute_with_input(
        env!("CARGO_BIN_EXE_tuki"),
        &script.0,
        &[],
        Some(b"Twilight\r\n\nYES\nno\n\n"),
    );

    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        concat!(
            "Name? [default] Empty? [fallback] Continue? [y/N] Again? [y/N] ",
            "Done [Press Enter] EOF? EOF? [y/N] ",
            "[\"Twilight\",\"fallback\",true,false,null,false]\n",
        )
    );
}

#[test]
fn console_ignores_a_closed_stdout_pipe() {
    let script = Script::new(
        r#"
            for (let i = 0; i < 100000; i++) {
                console.log('line ' + i);
            }

            console.error('finished');
        "#,
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg(&script.0)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    // Closing the read end makes every later write to stdout fail with a broken pipe.
    drop(child.stdout.take());

    let output = child.wait_with_output().unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(stderr, "finished\n");
}

#[test]
fn unresolved_top_level_await_exits_with_failure() {
    let output = Script::new("await new Promise(() => {});").run();

    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("Top-level await did not resolve"));
}

#[test]
fn unhandled_rejections_exit_with_diagnostics_and_cancel_host_work() {
    let output = Script::new(
        r#"
            Promise.reject(new Error('rejection marker'));
            setInterval(() => {}, 60000);
        "#,
    )
    .run();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1));
    assert!(stderr.contains("Unhandled promise rejection"));
    assert!(stderr.contains("rejection marker"));
    assert!(stderr.contains("main.mjs"));
}

#[test]
fn throwing_microtasks_exit_with_exception_diagnostics() {
    let output = Script::new(
        r#"
            queueMicrotask(() => {
                throw new Error('microtask marker');
            });
        "#,
    )
    .run();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1));
    assert!(stderr.contains("microtask marker"));
    assert!(!stderr.contains("Unhandled promise rejection"));
}

#[test]
fn caught_rejections_exit_successfully() {
    let output = Script::new(
        r#"
            const promise = Promise.reject('handled');

            queueMicrotask(() => promise.catch(() => console.log('caught')));
        "#,
    )
    .run();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout), "caught\n");
    assert!(output.stderr.is_empty());
}

#[test]
fn cached_private_modules_remain_inaccessible_from_cli() {
    let output = Script::new("await import('tuki:core/ops');").run();

    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("tuki:core/ops"));
}

#[cfg(feature = "typescript")]
#[test]
fn typescript_entrypoints_run_without_a_separate_cli_pipeline() {
    let output = Script::with_extension(
        r#"
            import { setImmediate } from 'timers/promises';

            enum Answer { Value = 42 }

            const value: number = await setImmediate(Answer.Value);

            console.log(value);
        "#,
        "ts",
    )
    .run();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout), "42\n");
    assert!(output.stderr.is_empty());
}

#[cfg(feature = "typescript")]
#[test]
fn uncaught_typescript_and_rejection_diagnostics_are_source_mapped() {
    for invocation in ["fail();", "Promise.resolve().then(fail);"] {
        let source = format!(
            "enum Kind {{ Value = 1 }}\n\nfunction fail(): never {{\n    throw new Error('source marker');\n}}\n{invocation}\n"
        );
        let output = Script::with_extension(&source, "ts").run();
        let stderr = String::from_utf8_lossy(&output.stderr);

        assert_eq!(output.status.code(), Some(1));
        assert!(stderr.contains("source marker"), "{stderr}");
        assert!(stderr.contains("main.ts:4:11"), "{stderr}");
    }
}

#[test]
fn sloppy_imports_flag_resolves_missing_extensions() {
    let script = Script::new(
        "import { value } from './value';\nconsole.log(value, process.execArgv.join());",
    );
    fs::write(
        script.0.with_file_name("value.js"),
        "export const value = 'value.js';",
    )
    .unwrap();
    let mut sloppy = Command::new(env!("CARGO_BIN_EXE_tuki"));
    sloppy.arg("--sloppy-imports").arg(&script.0);

    let strict = script.run();
    let sloppy = execute_command_with_input(sloppy, None);

    assert_eq!(strict.status.code(), Some(1), "{strict:?}");
    assert!(sloppy.status.success(), "{sloppy:?}");
    assert_eq!(
        String::from_utf8_lossy(&sloppy.stdout),
        "value.js --sloppy-imports\n"
    );
}

#[cfg(feature = "typescript")]
#[test]
fn jsx_options_come_from_the_working_directory_or_tsconfig_path() {
    let script =
        Script::new("import view from './view.jsx';\nconsole.log(view, process.execArgv.join());");
    let directory = script.0.parent().unwrap();
    fs::write(
        directory.join("view.jsx"),
        "const h = (type) => `h:${type}`;\nconst f = (type) => `f:${type}`;\nexport default <a />;",
    )
    .unwrap();
    fs::write(
        directory.join("jsconfig.json"),
        r#"{ "compilerOptions": { "jsx": "react", "jsxFactory": "f" } }"#,
    )
    .unwrap();
    fs::write(
        directory.join("tsconfig.json"),
        r#"{ "compilerOptions": { "jsx": "react", "jsxFactory": "h" } }"#,
    )
    .unwrap();
    let mut default = Command::new(env!("CARGO_BIN_EXE_tuki"));
    default.current_dir(directory).arg(&script.0);
    let mut explicit = Command::new(env!("CARGO_BIN_EXE_tuki"));
    explicit
        .current_dir(directory)
        .args(["--tsconfig-path", "jsconfig.json"])
        .arg(&script.0);

    let default = execute_command_with_input(default, None);
    let explicit = execute_command_with_input(explicit, None);

    assert!(default.status.success(), "{default:?}");
    assert_eq!(String::from_utf8_lossy(&default.stdout), "h:a \n");
    assert!(explicit.status.success(), "{explicit:?}");
    assert_eq!(
        String::from_utf8_lossy(&explicit.stdout),
        "f:a --tsconfig-path=jsconfig.json\n"
    );
}

#[cfg(feature = "typescript")]
#[test]
fn jsx_without_a_runtime_or_project_file_fails() {
    let script = Script::with_extension("export default <a />;", "jsx");
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));
    command
        .current_dir(script.0.parent().unwrap())
        .arg(&script.0);

    let output = execute_command_with_input(command, None);
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(
        stderr.contains("tsconfig.json or jsconfig.json"),
        "{stderr}"
    );
}

#[cfg(not(feature = "typescript"))]
#[test]
fn javascript_only_cli_reports_disabled_jsx() {
    let script = Script::with_extension("/** @jsx h */\nconst h = () => 1;\n<a />;", "jsx");

    let output = script.run();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1));
    assert!(
        stderr.contains("Runtime TypeScript support is disabled"),
        "{stderr}"
    );
}

#[cfg(not(feature = "typescript"))]
#[test]
fn javascript_only_cli_reports_disabled_runtime_typescript() {
    let output = Script::with_extension("const value: number = 42;", "ts").run();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1));
    assert!(
        stderr.contains("Runtime TypeScript support is disabled"),
        "{stderr}"
    );
}

#[test]
fn javascript_only_cli_does_not_link_the_typescript_transformer() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    let output = Command::new(env!("CARGO"))
        .args([
            "tree",
            "--offline",
            "--no-default-features",
            "--edges",
            "normal",
        ])
        .args(["--prefix", "none", "--manifest-path"])
        .arg(manifest)
        .output()
        .unwrap();

    assert!(output.status.success(), "{output:?}");

    let tree = String::from_utf8(output.stdout).unwrap();

    // Format detection and export analysis use the parser. Only TypeScript needs these.
    for excluded in [
        "oxc_transformer ",
        "oxc_codegen ",
        "oxc_semantic ",
        "oxc_traverse ",
        "tuki-transpiler ",
    ] {
        assert!(!tree.contains(excluded), "{excluded}is linked:\n{tree}");
    }

    assert!(tree.contains("oxc_parser "), "{tree}");
}

const PLAIN: &str = "42\n";
const COLORED: &str = "\u{1b}[33m42\u{1b}[39m\n";

/// Environment cases shared by the pipe and terminal tests, with the expected output
/// for a pipe and for a terminal. `FORCE_COLOR` takes precedence, as in Node. Each
/// case runs with `TERM=xterm-256color` unless it sets `TERM` itself.
/// Environment variables, then the expected output for a pipe and for a terminal.
type ColorCase = (
    &'static [(&'static str, &'static str)],
    &'static str,
    &'static str,
);

const COLOR_CASES: [ColorCase; 16] = [
    (&[], PLAIN, COLORED),
    (&[("FORCE_COLOR", "0")], PLAIN, PLAIN),
    (&[("FORCE_COLOR", "1")], COLORED, COLORED),
    (&[("FORCE_COLOR", "")], COLORED, COLORED),
    (&[("NO_COLOR", "1")], PLAIN, PLAIN),
    (&[("NO_COLOR", "")], PLAIN, COLORED),
    (&[("NODE_DISABLE_COLORS", "1")], PLAIN, PLAIN),
    (&[("FORCE_COLOR", "1"), ("NO_COLOR", "1")], COLORED, COLORED),
    (
        &[("FORCE_COLOR", "0"), ("NODE_DISABLE_COLORS", "")],
        PLAIN,
        PLAIN,
    ),
    (&[("FORCE_COLOR", "unknown")], PLAIN, PLAIN),
    (&[("TERM", "")], PLAIN, PLAIN),
    (&[("TERM", "dumb")], PLAIN, PLAIN),
    (&[("TERM", "dumb"), ("FORCE_COLOR", "1")], COLORED, COLORED),
    (&[("TERM", ""), ("COLORTERM", "truecolor")], PLAIN, COLORED),
    (&[("TERM", "vt100")], PLAIN, COLORED),
    (&[("CI", "true")], PLAIN, PLAIN),
];

/// Variables that Node's color depth detection reads.
const COLOR_VARIABLES: [&str; 18] = [
    "FORCE_COLOR",
    "NO_COLOR",
    "NODE_DISABLE_COLORS",
    "TERM",
    "TMUX",
    "CI",
    "CI_NAME",
    "APPVEYOR",
    "BUILDKITE",
    "CIRCLECI",
    "DRONE",
    "GITEA_ACTIONS",
    "GITHUB_ACTIONS",
    "GITLAB_CI",
    "TRAVIS",
    "TEAMCITY_VERSION",
    "TERM_PROGRAM",
    "COLORTERM",
];

fn color_command(script: &Script, variables: &[(&str, &str)]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command.arg(&script.0);

    for name in COLOR_VARIABLES {
        command.env_remove(name);
    }

    command.env("TERM", "xterm-256color");

    for (name, value) in variables {
        // An empty TERM stands for an unset one.
        if *name == "TERM" && value.is_empty() {
            command.env_remove(name);
        } else {
            command.env(name, value);
        }
    }

    command
}

#[test]
fn console_colors_follow_the_color_environment_when_piped() {
    let script = Script::new("console.log(42);");

    for (variables, piped, _) in COLOR_CASES {
        let output = color_command(&script, variables).output().unwrap();

        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            piped,
            "{variables:?}"
        );
    }
}

/// Run the CLI with stdout attached to a pseudo-terminal and return what it printed.
/// Windows has no POSIX pseudo-terminal API. Its ConPTY interface would need another
/// dependency, so terminal detection is covered on Unix only. Windows terminals also
/// ignore `TERM`, because Node reports at least 256 colors for them.
#[cfg(unix)]
fn run_in_terminal(command: Command) -> String {
    run_terminal_output(command, 1)
}

#[cfg(unix)]
fn run_terminal_output(mut command: Command, fd: u32) -> String {
    use std::{
        ffi::CStr,
        fs::{File, OpenOptions},
        os::fd::FromRawFd,
    };

    // SAFETY: Each libc call is checked before its result is used. The master
    // descriptor is owned by `master` immediately, and ptsname's buffer is copied
    // before any other pseudo-terminal call can overwrite it.
    let (mut master, terminal) = unsafe {
        let descriptor = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);

        assert!(descriptor >= 0, "posix_openpt failed");

        let master = File::from_raw_fd(descriptor);

        assert_eq!(libc::grantpt(descriptor), 0, "grantpt failed");
        assert_eq!(libc::unlockpt(descriptor), 0, "unlockpt failed");

        let name = libc::ptsname(descriptor);

        assert!(!name.is_null(), "ptsname failed");

        (master, CStr::from_ptr(name).to_string_lossy().into_owned())
    };
    let terminal = OpenOptions::new()
        .read(true)
        .write(true)
        .open(terminal)
        .unwrap();
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if fd == 1 {
        command.stdout(terminal);
    } else {
        command.stderr(terminal);
    }
    let mut child = command.spawn().unwrap();

    // The command owns the parent's terminal descriptor. Closing it leaves the child's
    // copies as the only ones, so reading ends when the child exits. Reading runs while
    // the child is alive because macOS discards unread output when the terminal closes.
    drop(command);

    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut buffer = [0; 256];

        loop {
            match master.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => bytes.extend_from_slice(&buffer[..count]),
                // Linux and macOS report EIO once the last terminal descriptor closes.
                Err(error) if error.raw_os_error() == Some(libc::EIO) => break,
                Err(error) => panic!("Cannot read terminal output: {error}"),
            }
        }

        bytes
    });
    let status = child.wait().unwrap();
    let bytes = reader.join().unwrap();

    assert!(status.success(), "{status:?}");

    // Terminals translate line feeds to carriage return and line feed.
    String::from_utf8(bytes).unwrap().replace("\r\n", "\n")
}

#[cfg(unix)]
#[test]
fn console_colors_follow_the_color_environment_in_a_terminal() {
    let script = Script::new("console.log(42);");

    for (variables, _, terminal) in COLOR_CASES {
        let output = run_in_terminal(color_command(&script, variables));

        assert_eq!(output, terminal, "{variables:?}");
    }
}

const EXIT_SCENARIOS: &str = r#"
    const mode = process.argv[2];

    if (mode === 'exit-code') {
        process.exitCode = 7;
    }

    if (mode === 'exit') {
        try {
            process.exit(3);
        } catch {
            console.log('caught');
        } finally {
            console.log('finally');
        }
    }

    if (mode === 'async') {
        (async () => {
            try {
                await null;
                process.exit(4);
            } catch {
                console.log('caught');
            }
        })();
        setTimeout(() => console.log('timer'), 10);
    }

    if (mode === 'tick') {
        process.nextTick(() => process.exit(5));
        setTimeout(() => console.log('timer'), 0);
    }

    if (mode === 'throw') {
        process.exitCode = 9;
        throw new Error('boom');
    }

    if (mode === 'negative') {
        process.exit(-1);
    }

    if (mode === 'wide') {
        process.exit(256 + 12);
    }

    console.log(`end:${mode}`);
"#;

const EXIT_MODES: [&str; 8] = [
    "none",
    "exit-code",
    "exit",
    "async",
    "tick",
    "throw",
    "negative",
    "wide",
];

#[test]
fn process_exit_and_exit_code_set_the_cli_status() {
    let script = Script::with_extension(EXIT_SCENARIOS, "cjs");
    let expected: [(i32, &str); 8] = [
        (0, "end:none\n"),
        (7, "end:exit-code\n"),
        (3, ""),
        (4, "end:async\n"),
        (5, "end:tick\n"),
        (1, ""),
        (255, ""),
        (12, ""),
    ];

    for (mode, (code, stdout)) in EXIT_MODES.iter().zip(expected) {
        let output = execute_with_arguments(env!("CARGO_BIN_EXE_tuki"), &script.0, &[mode]);

        // Windows keeps the full 32-bit exit code.
        let code = if cfg!(windows) && mode == &"negative" {
            -1
        } else if cfg!(windows) && mode == &"wide" {
            268
        } else {
            code
        };

        assert_eq!(output.status.code(), Some(code), "{mode}: {output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), stdout, "{mode}");
    }
}

#[test]
fn cli_passes_script_arguments_and_host_environment_to_process() {
    let script = Script::new(
        r#"
            console.log(JSON.stringify({
                arguments: process.argv.slice(2),
                script: process.argv[1].endsWith("main.mjs"),
                execPath: process.argv[0] === process.execPath,
                execArgv: process.execArgv,
                marker: process.env.TUKI_CLI_MARKER,
            }));
        "#,
    );
    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg(&script.0)
        .args(["--flag", "value", "-x"])
        .env("TUKI_CLI_MARKER", "from host")
        .output()
        .unwrap();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        concat!(
            r#"{"arguments":["--flag","value","-x"],"script":true,"execPath":true,"#,
            r#""execArgv":[],"marker":"from host"}"#,
            "\n",
        )
    );
}

#[test]
fn cli_forwards_known_runtime_flags_after_the_entrypoint() {
    let script =
        Script::new("console.log(JSON.stringify([process.argv.slice(2), process.execArgv]));");
    // Exercise each flag as the first argument, before any other positional
    // can activate clap's trailing argument handling.
    for flag in [
        "--help",
        "-h",
        "--version",
        "-V",
        "--jitless",
        "--watch",
        "--eval",
        "-p",
        "--env-file",
        "--import",
        "--require",
    ] {
        let output = execute_with_arguments(
            env!("CARGO_BIN_EXE_tuki"),
            &script.0,
            &[flag, "value", "--", "-x"],
        );
        assert!(output.status.success(), "{flag}: {output:?}");
        let actual: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(
            actual,
            serde_json::json!([[flag, "value", "--", "-x"], []]),
            "{flag}"
        );
        assert!(output.stderr.is_empty(), "{flag}: {output:?}");
    }
}

#[test]
fn cli_still_parses_runtime_flags_before_the_entrypoint() {
    let script =
        Script::new("console.log(JSON.stringify([process.argv.slice(2), process.execArgv]));");
    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--jitless")
        .arg("--")
        .arg(&script.0)
        .args(["--help", "--version"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let actual: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        actual,
        serde_json::json!([["--help", "--version"], ["--jitless"]])
    );

    let help = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--help")
        .output()
        .unwrap();
    assert!(help.status.success(), "{help:?}");
    assert!(String::from_utf8_lossy(&help.stdout).contains("Usage: tuki"));
    let version = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(version.status.success(), "{version:?}");
    assert!(String::from_utf8_lossy(&version.stdout).starts_with("tuki "));
}

/// Module graphs that would reach QuickJS's evaluating-module assertion without the
/// loader's checks. Each runs in its own process, so an engine abort fails only that
/// scenario and reports a signal instead of an exit code.
const MODULE_STABILITY_SCENARIOS: [(&str, &str, &str); 9] = [
    (
        "evaluating-entry",
        "main.mjs",
        r#""ERR_REQUIRE_CYCLE_MODULE""#,
    ),
    (
        "cjs-requires-evaluating",
        "main.mjs",
        r#""ERR_REQUIRE_CYCLE_MODULE""#,
    ),
    ("mixed-cycle", "main.mjs", r#""ERR_REQUIRE_CYCLE_MODULE""#),
    (
        "reentrant-require",
        "main.cjs",
        r#"["ERR_REQUIRE_CYCLE_MODULE","ERR_REQUIRE_CYCLE_MODULE"]"#,
    ),
    (
        "top-level-await",
        "main.cjs",
        concat!(
            r#"["ERR_REQUIRE_ASYNC_MODULE","ERR_REQUIRE_ASYNC_MODULE","#,
            r#""ERR_REQUIRE_ASYNC_MODULE","indirect:direct",1]"#,
        ),
    ),
    (
        "rejected-evaluation",
        "main.cjs",
        r#"["evaluation failed","evaluation failed","evaluation failed",1]"#,
    ),
    ("previously-evaluated", "main.mjs", "[true,true,1]"),
    ("repeated", "main.cjs", "[true,1]"),
    // Node throws ERR_REQUIRE_ESM_RACE_CONDITION here because its loader is
    // asynchronous. Tuki loads the graph synchronously and evaluates it once.
    (
        "concurrent-dynamic",
        "main.mjs",
        "[true,true,true,true,1,1]",
    ),
];

fn module_stability_fixture(scenario: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tuki-runtime/tests/fixtures/module-stability")
        .join(scenario)
}

#[test]
fn module_interop_edge_cases_fail_with_javascript_errors_instead_of_aborting() {
    for (scenario, entry, expected) in MODULE_STABILITY_SCENARIOS {
        let path = module_stability_fixture(scenario).join(entry);
        let output = execute(env!("CARGO_BIN_EXE_tuki"), &path);

        assert_eq!(output.status.code(), Some(0), "{scenario}: {output:?}");
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            format!("{expected}\n"),
            "{scenario}"
        );
    }
}

#[test]
fn environment_files_preserve_host_values_and_last_file_wins() {
    let script = Script::new("console.log(process.env.TUKI_ENV_A, process.env.TUKI_ENV_B);");
    let directory = script.0.parent().unwrap();
    let first = directory.join("first.env");
    let second = directory.join("second.env");
    fs::write(&first, "TUKI_ENV_A=first\nTUKI_ENV_B=first\n").unwrap();
    fs::write(&second, "TUKI_ENV_A=second\nTUKI_ENV_B=second\n").unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--env-file")
        .arg(first)
        .arg("--env-file-if-exists")
        .arg(directory.join("missing.env"))
        .arg("--env-file")
        .arg(second)
        .arg(&script.0)
        .env_remove("TUKI_ENV_A")
        .env("TUKI_ENV_B", "host")
        .output()
        .unwrap();

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout), "second host\n");
}

#[test]
fn inline_eval_and_print() {
    for (flag, code, expected) in [
        ("--eval", "console.log(6 * 7)", "42\n"),
        ("--print", "let x = 6; x * 7", "42\n"),
        ("-p", "require('node:path').basename('/a/b')", "b\n"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
            .args([flag, code])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), expected);
    }
}

fn inline(arguments: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_tuki"))
        .args(arguments)
        .env("NO_COLOR", "1")
        .output()
        .unwrap()
}

fn inline_stdout(arguments: &[&str]) -> String {
    let output = inline(arguments);

    assert!(output.status.success(), "{output:?}");
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn inline_script_input_has_node_eval_bindings() {
    let bindings = inline_stdout(&[
        "-e",
        "console.log(__filename, __dirname, module.id, typeof exports, require === globalThis.require)",
    ]);
    let script_scope = inline_stdout(&[
        "-e",
        "x = 5; var y = 2; console.log(globalThis.x, globalThis.y)",
    ]);
    let node_crypto = inline_stdout(&["-e", "console.log(crypto === require('node:crypto'))"]);

    assert_eq!(bindings, "[eval] . [eval] object true\n");
    assert_eq!(script_scope, "5 2\n");
    assert_eq!(node_crypto, "true\n");
}

#[test]
fn inline_input_exposes_builtin_modules_as_globals() {
    for flag in ["-e", "--eval"] {
        let lazy = inline_stdout(&[
            flag,
            "const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'os'); \
             console.log(typeof descriptor.get, descriptor.enumerable, os === require('node:os'))",
        ]);
        let replaced = inline_stdout(&[
            flag,
            "os = 1; console.log(os, Object.keys(globalThis).includes('os'))",
        ]);
        let module_input = inline_stdout(&[
            flag,
            "await 0; console.log(typeof os.EOL, typeof __filename)",
        ]);

        assert_eq!(lazy, "function false true\n");
        assert_eq!(replaced, "1 true\n");
        assert_eq!(module_input, "string undefined\n");
    }
}

#[test]
fn inline_require_resolves_from_current_directory() {
    let fixture = Script::with_extension("module.exports = 42;", "cjs");
    let directory = fixture.0.parent().unwrap();

    for (code, expected) in [
        (
            "console.log(require('./main.cjs'), typeof os.EOL)",
            "42 string\n",
        ),
        ("await 0; console.log(typeof os.EOL)", "string\n"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
            .current_dir(directory)
            .args(["-e", code])
            .output()
            .unwrap();

        assert!(output.status.success(), "{output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), expected);
    }
}

#[test]
fn inline_input_reports_errors_from_builtin_module_globals() {
    let output = inline(&[
        "-e",
        "os.userInfo({ get encoding() { throw new Error('xyz'); } })",
    ]);

    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("Error: xyz"),
        "{output:?}"
    );
}

#[test]
fn print_logs_script_completion_values_at_exit_and_rejects_module_input() {
    let printed = inline_stdout(&["-p", "setTimeout(() => console.log('timer')); 'completion'"]);
    let module_input = inline(&["-p", "import fs from 'node:fs'; 1"]);

    assert_eq!(printed, "timer\ncompletion\n");
    assert_eq!(module_input.status.code(), Some(1), "{module_input:?}");
    assert!(
        String::from_utf8_lossy(&module_input.stderr)
            .contains("--print cannot be used with ESM input"),
        "{module_input:?}"
    );
}

#[test]
fn preloads_require_before_import_without_draining_host_work() {
    let script = Script::new("console.log(globalThis.order.join(',')); globalThis.ready = true;");
    let directory = script.0.parent().unwrap();
    let required = directory.join("preload.cjs");
    let imported = directory.join("preload.mjs");
    fs::write(
        &required,
        "globalThis.order = ['require']; setTimeout(() => console.log(globalThis.ready), 20);",
    )
    .unwrap();
    fs::write(
        &imported,
        "await Promise.resolve(); globalThis.order.push('import');",
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--import")
        .arg(imported)
        .arg("--require")
        .arg(required)
        .arg(&script.0)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "require,import\ntrue\n"
    );
}

/// A package directory for `tuki run`, with `package.json` scripts.
fn package_fixture(scripts: serde_json::Value) -> Script {
    let script = Script::new("");
    let manifest = serde_json::json!({ "scripts": scripts });

    fs::write(
        script.0.parent().unwrap().join("package.json"),
        manifest.to_string(),
    )
    .unwrap();
    script
}

fn tuki_run(directory: &Path, arguments: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_tuki"))
        .current_dir(directory)
        .arg("run")
        .args(arguments)
        .env_remove("TUKI_NODE_SHIM_DIR")
        .output()
        .unwrap()
}

#[test]
fn run_finds_package_scripts_in_parent_directory() {
    let package = package_fixture(serde_json::json!({ "hello": "echo hello" }));
    let directory = package.0.parent().unwrap();
    let nested = directory.join("nested");
    fs::create_dir(&nested).unwrap();

    let output = tuki_run(&nested, &["hello"]);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "hello");
}

#[test]
fn the_run_flag_is_gone() {
    let package = package_fixture(serde_json::json!({ "hello": "echo hello" }));
    let output = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .current_dir(package.0.parent().unwrap())
        .args(["--run", "hello"])
        .output()
        .unwrap();

    assert!(!output.status.success(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("--run"),
        "{output:?}"
    );
}

#[test]
fn run_redirects_node_to_tuki_and_forwards_arguments() {
    let package = package_fixture(serde_json::json!({
        "versions": "node -p \"typeof process.versions.tuki\"",
        "arguments": "node -e \"console.log(JSON.stringify(process.argv.slice(1)))\" --",
        "nested": "node -e \"require('node:child_process').execFileSync('node', ['-p', 'typeof process.versions.tuki'], { stdio: 'inherit' })\"",
        "version": "node --version",
    }));
    let directory = package.0.parent().unwrap();

    let versions = tuki_run(directory, &["versions"]);
    assert!(versions.status.success(), "{versions:?}");
    assert_eq!(String::from_utf8_lossy(&versions.stdout).trim(), "string");

    // Like npm, the first `--` is dropped wherever it appears.
    for forwarded in [
        &["a b", "--flag", "-n"][..],
        &["--", "a b", "--flag", "-n"],
        &["a b", "--", "--flag", "-n"],
    ] {
        let arguments = tuki_run(directory, &[&["arguments"], forwarded].concat());
        assert!(arguments.status.success(), "{arguments:?}");
        assert_eq!(
            String::from_utf8_lossy(&arguments.stdout).trim(),
            r#"["a b","--flag","-n"]"#
        );
    }
    let separators = tuki_run(directory, &["arguments", "--", "--", "x"]);
    assert_eq!(
        String::from_utf8_lossy(&separators.stdout).trim(),
        r#"["--","x"]"#,
        "{separators:?}"
    );

    let nested = tuki_run(directory, &["nested"]);
    assert!(nested.status.success(), "{nested:?}");
    assert_eq!(String::from_utf8_lossy(&nested.stdout).trim(), "string");

    let version = tuki_run(directory, &["version"]);
    assert!(version.status.success(), "{version:?}");
    assert!(
        String::from_utf8_lossy(&version.stdout).starts_with("v24."),
        "{version:?}"
    );
}

#[test]
fn run_through_the_shim_treats_run_and_upgrade_as_script_names() {
    let package = package_fixture(serde_json::json!({ "start": "node run && node upgrade" }));
    let directory = package.0.parent().unwrap();
    fs::write(directory.join("run"), "console.log('run file');").unwrap();
    fs::write(directory.join("upgrade"), "console.log('upgrade file');").unwrap();

    let output = tuki_run(directory, &["start"]);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        if cfg!(windows) {
            "run file\r\nupgrade file\r\n"
        } else {
            "run file\nupgrade file\n"
        }
    );
}

#[test]
fn run_reports_exit_codes_and_removes_the_shim() {
    let package = package_fixture(serde_json::json!({
        "fail": "exit 7",
        "shim": "node -p process.env.TUKI_NODE_SHIM_DIR",
    }));
    let directory = package.0.parent().unwrap();

    let fail = tuki_run(directory, &["fail"]);
    assert_eq!(fail.status.code(), Some(7), "{fail:?}");

    let shim = tuki_run(directory, &["shim"]);
    assert!(shim.status.success(), "{shim:?}");
    let shim_directory = String::from_utf8_lossy(&shim.stdout).trim().to_owned();
    assert!(!shim_directory.is_empty(), "{shim:?}");
    assert!(!Path::new(&shim_directory).exists(), "{shim_directory}");
}

#[test]
fn run_without_the_shim_leaves_node_alone() {
    let package = package_fixture(serde_json::json!({
        "shim": "tuki-print-shim",
    }));
    let directory = package.0.parent().unwrap();
    let bin = directory.join("node_modules").join(".bin");
    fs::create_dir_all(&bin).unwrap();
    // Prints the shim variable, which only a shimmed run sets.
    if cfg!(windows) {
        fs::write(
            bin.join("tuki-print-shim.cmd"),
            "@echo [%TUKI_NODE_SHIM_DIR%]\r\n",
        )
        .unwrap();
    } else {
        let launcher = bin.join("tuki-print-shim");
        fs::write(&launcher, "#!/bin/sh\necho \"[$TUKI_NODE_SHIM_DIR]\"\n").unwrap();
        make_executable(&launcher);
    }

    for flag in ["-n", "--no-node-shim"] {
        let output = tuki_run(directory, &[flag, "shim"]);
        assert!(output.status.success(), "{output:?}");
        let printed = String::from_utf8_lossy(&output.stdout);
        assert!(
            printed.trim() == "[]" || printed.trim() == "[%TUKI_NODE_SHIM_DIR%]",
            "{output:?}"
        );
    }
}

#[test]
fn run_executes_node_modules_bin_from_parent_directories() {
    let package = package_fixture(serde_json::json!({}));
    let root = package.0.parent().unwrap();
    let workspace = root.join("packages").join("app");
    let bin = root.join("node_modules").join(".bin");
    fs::create_dir_all(&workspace).unwrap();
    fs::create_dir_all(&bin).unwrap();
    fs::write(workspace.join("package.json"), "{}").unwrap();
    fs::write(
        root.join("node_modules").join("greet.js"),
        "console.log(`${typeof process.versions.tuki} ${process.argv.slice(2).join(',')}`);",
    )
    .unwrap();
    // The launchers npm installs: a shebang script on Unix and a .cmd file on Windows.
    if cfg!(windows) {
        fs::write(
            bin.join("greet.cmd"),
            "@node \"%~dp0\\..\\greet.js\" %*\r\n",
        )
        .unwrap();
    } else {
        let launcher = bin.join("greet");
        fs::write(
            &launcher,
            format!(
                "#!/usr/bin/env node\nrequire({:?});\n",
                root.join("node_modules").join("greet.js")
            ),
        )
        .unwrap();
        make_executable(&launcher);
    }

    let output = tuki_run(&workspace, &["greet", "a", "--b"]);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        "string a,--b"
    );

    let missing = tuki_run(&workspace, &["missing"]);
    assert_eq!(missing.status.code(), Some(1), "{missing:?}");
    assert!(
        String::from_utf8_lossy(&missing.stderr).contains("Missing package script \"missing\""),
        "{missing:?}"
    );
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) {}

/// The child handles a termination request, and `tuki run` reports how it exited.
#[cfg(unix)]
#[test]
fn run_forwards_termination_requests_to_the_child() {
    let package = package_fixture(serde_json::json!({
        "wait": "node -e \"process.on('SIGTERM', () => process.exit(3)); setInterval(() => {}, 1000); console.log('ready')\"",
    }));
    let mut child = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .current_dir(package.0.parent().unwrap())
        .args(["run", "wait"])
        .env_remove("TUKI_NODE_SHIM_DIR")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ready = [0; 6];
    child.stdout.take().unwrap().read_exact(&mut ready).unwrap();
    assert_eq!(&ready, b"ready\n");

    // SAFETY: Sends a signal to the child process started above.
    unsafe {
        libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
    }

    assert_eq!(child.wait().unwrap().code(), Some(3));
}

#[test]
fn watch_restarts_after_source_changes() {
    let script = Script::new(
        "import { writeFileSync } from 'node:fs'; writeFileSync(import.meta.dirname + '/marker.txt', 'first');",
    );
    let marker = script.0.parent().unwrap().join("marker.txt");
    let mut child = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .arg("--watch")
        .arg(&script.0)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    let wait_for = |expected: &str| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if fs::read_to_string(&marker).is_ok_and(|text| text == expected) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        false
    };

    let first = wait_for("first");
    let second = first && fs::write(&script.0,
        "import { writeFileSync } from 'node:fs'; writeFileSync(import.meta.dirname + '/marker.txt', 'second');")
        .is_ok() && wait_for("second");
    let _ = child.kill();
    let _ = child.wait();
    assert!(first && second, "watch mode did not restart the entrypoint");
}

#[test]
fn process_stdio_reads_and_writes_binary_data() {
    let script = Script::new(
        r#"
        import p, { stdin, stdout, stderr } from 'node:process';
        import { Readable, Writable } from 'node:stream';
        if (p !== process || stdin !== process.stdin || stdout !== process.stdout || stderr !== process.stderr)
            throw new Error('stdio identity');
        if (!(stdin instanceof Readable) || !(stdout instanceof Writable) || !(stderr instanceof Writable))
            throw new Error('stdio stream type');
        if (stdin.fd !== 0 || stdout.fd !== 1 || stderr.fd !== 2) throw new Error('fd');
        if (stdout.isTTY !== undefined || stdin.isTTY !== undefined) throw new Error('unexpected tty');
        for await (const chunk of stdin) stdout.write(chunk);
        await new Promise(resolve => stderr.write('done', resolve));
    "#,
    );
    let output = execute_with_input(
        env!("CARGO_BIN_EXE_tuki"),
        &script.0,
        &[],
        Some(b"hello\0\xff\n"),
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, b"hello\0\xff\n");
    assert_eq!(output.stderr, b"done");
}

#[test]
fn paused_or_unrefed_stdin_does_not_prevent_exit() {
    for operation in [
        "process.stdin.pause()",
        "process.stdin.unref()",
        "process.stdin.destroy()",
    ] {
        let script = Script::new(&format!(
            "process.stdin.resume(); await new Promise(r => setTimeout(r, 30)); {operation};"
        ));
        let mut child = Command::new(env!("CARGO_BIN_EXE_tuki"))
            .arg(&script.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // Keep the write end open so EOF cannot wake the pending read.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                assert!(status.success(), "{operation}: {status:?}");
                break;
            }
            if Instant::now() >= deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("stdin kept runtime alive: {operation}");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

#[test]
fn tty_redirected_descriptors_and_module_identity() {
    let script = Script::new(
        r#"
        import tty, { isatty, ReadStream, WriteStream } from 'node:tty';
        import bare from 'tty';
        if (tty !== bare || tty.ReadStream !== ReadStream || tty.WriteStream !== WriteStream)
            throw new Error('tty identity');
        for (const fd of [-1, 1.5, NaN, '1', 2147483648, 0, 1, 2]) {
            if (isatty(fd)) throw new Error('unexpected TTY: ' + fd);
        }
        if (process.stdin instanceof ReadStream || process.stdout instanceof WriteStream)
            throw new Error('redirected stream is a TTY');
        for (const Class of [ReadStream, WriteStream]) {
            try { new Class(1); } catch (error) {
                if (error.code !== 'ERR_TTY_INIT_FAILED') throw error;
                continue;
            }
            throw new Error('nonterminal constructor succeeded');
        }
    "#,
    );
    let output = execute_with_input(env!("CARGO_BIN_EXE_tuki"), &script.0, &[], Some(b""));
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn child_process_spawn_and_sync() {
    let child = Script::new("console.log('child output')");
    let source = format!(
        r#"
        import {{ spawn, spawnSync }} from 'node:child_process';
        import {{ once }} from 'node:events';
        const child = spawn(process.execPath, [{:?}]);
        let output = '';
        child.stdout.on('data', data => output += data.toString());
        const [code] = await once(child, 'close');
        if (code !== 0 || output.trim() !== 'child output') throw new Error('async child: ' + output);
        const result = spawnSync(process.execPath, [{:?}], {{ encoding: 'utf8' }});
        if (result.status !== 0 || result.stdout.trim() !== 'child output') throw new Error('sync child');
    "#,
        child.0.to_string_lossy(),
        child.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn child_process_exec_file_and_promisify() {
    let child = Script::new("console.log('hello'); console.error('world');");
    let source = format!(
        r#"
        import {{ execFile, execFileSync, exec, execSync }} from 'node:child_process';
        import {{ promisify }} from 'node:util';
        const pending = promisify(execFile)(process.execPath, [{:?}]);
        if (!pending.child) throw new Error('missing child');
        const result = await pending;
        if (result.stdout.trim() !== 'hello' || result.stderr.trim() !== 'world') throw new Error('execFile');
        const sync = execFileSync(process.execPath, [{:?}], {{ encoding: 'utf8' }});
        if (sync.trim() !== 'hello') throw new Error('execFileSync');
        const shell = await promisify(exec)('echo tuki');
        if (shell.stdout.trim() !== 'tuki' || execSync('echo tuki', {{ encoding: 'utf8' }}).trim() !== 'tuki')
            throw new Error('shell');
    "#,
        child.0.to_string_lossy(),
        child.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn child_process_input_limits_and_failed_spawn() {
    let echo = Script::new(
        r#"
        for await (const chunk of process.stdin) process.stdout.write(chunk);
    "#,
    );
    let noisy = Script::new("process.stdout.write('0123456789');");
    let source = format!(
        r#"
        import {{ spawn, spawnSync, execFile }} from 'node:child_process';
        import {{ once }} from 'node:events';
        const child = spawn(process.execPath, [{:?}]);
        let output = '';
        child.stdout.on('data', chunk => output += chunk.toString());
        child.stdin.end('input');
        const [code] = await once(child, 'close');
        if (code !== 0 || output !== 'input') throw new Error('stdin: ' + output);
        const result = spawnSync(process.execPath, [{:?}], {{ input: 'sync input', encoding: 'utf8' }});
        if (result.status !== 0 || result.stdout !== 'sync input') throw new Error('sync input');
        const limited = spawnSync(process.execPath, [{:?}], {{ maxBuffer: 3, encoding: 'utf8' }});
        if (limited.error?.code !== 'ENOBUFS' || limited.stdout !== '012') throw new Error('sync limit');
        await new Promise((resolve, reject) => {{
            execFile(process.execPath, [{:?}], {{ maxBuffer: 3 }}, (error, stdout) => {{
                if (error?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || stdout !== '012')
                    reject(new Error('async limit'));
                else resolve();
            }});
        }});
        const missing = spawn('tuki-nonexistent-command-fixture-7ad89d');
        const [failure] = await once(missing, 'error');
        if (failure.code !== 'ENOENT') throw new Error('spawn failure');
    "#,
        echo.0.to_string_lossy(),
        echo.0.to_string_lossy(),
        noisy.0.to_string_lossy(),
        noisy.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn child_process_redirects_runtime_file_descriptor() {
    let child = Script::new("process.stdout.write('redirected')");
    let source = format!(
        r#"
        import fs from 'node:fs';
        import {{ spawnSync }} from 'node:child_process';
        const dir = fs.mkdtempSync('tuki-child-fd-');
        try {{
            const path = dir + '/out';
            const fd = fs.openSync(path, 'w');
            try {{
                const result = spawnSync(process.execPath, [{:?}], {{ stdio: ['ignore', fd, 'pipe'] }});
                if (result.status !== 0) throw result.error ?? new Error('child failed');
                fs.writeSync(fd, '!');
            }} finally {{ fs.closeSync(fd); }}
            if (fs.readFileSync(path, 'utf8') !== 'redirected!') throw new Error('descriptor forwarding');
        }} finally {{ fs.rmSync(dir, {{ recursive: true, force: true }}); }}
    "#,
        child.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[test]
fn child_process_fork_json_ipc() {
    let child = Script::new(
        r#"
        if (!process.connected || typeof process.send !== 'function') throw new Error('no IPC');
        process.on('message', message => {
            process.send({ echo: message }, error => {
                if (error) throw error;
                process.disconnect();
            });
        });
    "#,
    );
    let source = format!(
        r#"
        import {{ fork }} from 'node:child_process';
        import {{ once }} from 'node:events';
        const child = fork({:?}, [], {{ silent: true }});
        const message = once(child, 'message');
        const close = once(child, 'close');
        child.send({{ value: 42 }});
        const [result] = await message;
        if (result.echo.value !== 42) throw new Error('wrong IPC reply');
        const [code] = await close;
        if (code !== 0 || child.connected) throw new Error('IPC shutdown');
    "#,
        child.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[cfg(unix)]
#[test]
fn child_process_delivers_signal_and_reports_exit() {
    let child = Script::new("setInterval(() => {}, 1000);");
    let source = format!(
        r#"
        import {{ spawn }} from 'node:child_process';
        import {{ once }} from 'node:events';
        const child = spawn(process.execPath, [{:?}]);
        const exited = once(child, 'exit');
        const closed = once(child, 'close');
        await once(child, 'spawn');
        if (!child.kill(0) || child.killed) throw new Error('signal 0');
        if (!child.kill('SIGTERM') || !child.killed) throw new Error('signal delivery');
        const [code, signal] = await exited;
        if (code !== null || signal !== 'SIGTERM') throw new Error('signal status');
        await closed;
        if (child.kill('SIGTERM')) throw new Error('reaped child accepted a signal');
    "#,
        child.0.to_string_lossy()
    );
    let output = Script::new(&source).run();
    assert!(output.status.success(), "{output:?}");
}

#[cfg(unix)]
#[test]
fn process_umask_changes_real_file_creation_permissions() {
    let script = Script::new(
        r#"
        import process, { umask } from 'node:process';
        import { writeFileSync, statSync, unlinkSync } from 'node:fs';
        const initial = umask();
        if (process.umask !== umask || typeof initial !== 'number')
            throw new Error('umask identity');
        const file = new URL('./umask-probe', import.meta.url);
        try {
            if (umask('077') !== initial || umask() !== 0o077)
                throw new Error('umask read/write');
            writeFileSync(file, 'probe', { mode: 0o666 });
            if ((statSync(file).mode & 0o777) !== 0o600)
                throw new Error('umask did not affect permissions');
            unlinkSync(file);
        } finally {
            umask(initial);
        }
        if (umask() !== initial) throw new Error('umask restore');
    "#,
    );
    let result = script.run();
    assert!(result.status.success(), "{result:?}");
}

#[test]
fn net_address_attempt_timeout_defaults_are_mutable_and_validated() {
    let script = Script::new(
        r#"
        import net, { getDefaultAutoSelectFamilyAttemptTimeout as getTimeout,
            setDefaultAutoSelectFamilyAttemptTimeout as setTimeout } from 'node:net';
        import assert from 'node:assert/strict';
        assert.equal(net.getDefaultAutoSelectFamilyAttemptTimeout, getTimeout);
        assert.equal(getTimeout(), 250);
        setTimeout(1);
        assert.equal(getTimeout(), 10);
        setTimeout(750);
        assert.equal(getTimeout(), 750);
        assert.throws(() => setTimeout(0), { code: 'ERR_OUT_OF_RANGE' });
        assert.throws(() => setTimeout('10'), { code: 'ERR_INVALID_ARG_TYPE' });
        assert.equal(getTimeout(), 750);
    "#,
    );
    let result = script.run();
    assert!(result.status.success(), "{result:?}");
}

#[test]
fn process_metadata_kill_and_warning() {
    let script = Script::new(
        r#"
        import process, { features, versions, release, uptime, kill, emitWarning } from 'node:process';
        import { once } from 'node:events';
        if (process !== globalThis.process || process.getBuiltinModule('process') !== process)
            throw new Error('process identity');
        if (process.getBuiltinModule('node:fs') !== process.getBuiltinModule('fs') ||
            process.getBuiltinModule('missing-tuki-module') !== undefined)
            throw new Error('builtin lookup');
        if (release.name !== 'tuki' || !versions.ada || !versions.icu4x || !versions.tokio ||
            versions.v8 !== '13.6.233.17-node.66' || versions.node !== '24.24.0' ||
            process.version !== 'v' + versions.node || !versions.tuki || !versions.libjs || features.uv !== false ||
            !features.require_module || typeof features.debug !== 'boolean')
            throw new Error('metadata: ' + JSON.stringify({ versions, features, release, version: process.version }));
        const start = uptime();
        await new Promise(resolve => setTimeout(resolve, 20));
        if (uptime() <= start || !kill(process.pid, 0)) throw new Error('uptime/kill');
        const pending = once(process, 'warning');
        emitWarning('example', { type: 'CustomWarning', code: 'TUKI_TEST', detail: 'detail' });
        const [warning] = await pending;
        if (warning.name !== 'CustomWarning' || warning.code !== 'TUKI_TEST' || warning.detail !== 'detail')
            throw new Error('warning');
    "#,
    );
    let result = script.run();
    assert!(result.status.success(), "{result:?}");
    assert!(String::from_utf8_lossy(&result.stderr).contains("[TUKI_TEST] CustomWarning: example"));
}

#[test]
fn process_lifecycle_before_exit_and_explicit_exit() {
    let normal = Script::new(
        r#"
        let count = 0;
        process.on('beforeExit', code => {
            console.log('before:' + code);
            if (++count === 1) setTimeout(() => console.log('timer'), 10);
        });
        process.on('exit', code => {
            console.log('exit:' + code);
            setTimeout(() => console.log('unreachable'), 1);
        });
        process.exitCode = 7;
    "#,
    );
    let result = normal.run();
    assert_eq!(result.status.code(), Some(7), "{result:?}");
    assert_eq!(
        String::from_utf8_lossy(&result.stdout).replace("\r\n", "\n"),
        "before:7\ntimer\nbefore:7\nexit:7\n"
    );

    let explicit = Script::new(
        r#"
        process.on('beforeExit', () => console.log('unreachable'));
        process.on('exit', code => console.log('exit:' + code));
        process.exit(3);
    "#,
    );
    let result = explicit.run();
    assert_eq!(result.status.code(), Some(3), "{result:?}");
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "exit:3");
}

#[test]
fn process_rejection_and_uncaught_events() {
    let script = Script::new(
        r#"
        const reason = new Error('rejected');
        let pending;
        process.on('unhandledRejection', (error, promise) => {
            if (error !== reason || promise !== pending) throw new Error('rejection identity');
            console.log('unhandled');
            setTimeout(() => pending.catch(() => {}), 1);
        });
        process.on('rejectionHandled', promise => {
            if (promise !== pending) throw new Error('handled identity');
            console.log('handled');
            process.nextTick(() => { throw new Error('tick failure'); });
        });
        process.on('uncaughtExceptionMonitor', (error, origin) => console.log('monitor:' + error.message + ':' + origin));
        process.on('uncaughtException', (error, origin) => console.log('caught:' + error.message + ':' + origin));
        pending = Promise.reject(reason);
    "#,
    );
    let result = script.run();
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        String::from_utf8_lossy(&result.stdout).replace("\r\n", "\n"),
        "unhandled\nhandled\nmonitor:tick failure:uncaughtException\ncaught:tick failure:uncaughtException\n"
    );
}

#[cfg(unix)]
#[test]
fn process_signal_event_and_unreferenced_listener() {
    let script = Script::new(
        r#"
        let count = 0;
        const handler = (name) => {
            if (name !== 'SIGUSR1') throw new Error('signal name');
            count++;
            process.removeListener('SIGUSR1', handler);
        };
        process.on('SIGUSR1', handler);
        process.kill(process.pid, 'SIGUSR1');
        await new Promise(resolve => setTimeout(resolve, 100));
        if (count !== 1) throw new Error('missing signal');
        process.on('SIGUSR2', () => {});
        // A signal listener alone is not a referenced task.
        console.log('done');
    "#,
    );
    let result = script.run();
    assert!(result.status.success(), "{result:?}");
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "done");
}

#[test]
fn process_warning_cli_flags() {
    let script = Script::new(
        r#"
        process.on('warning', warning => console.log(warning.name));
        process.emitWarning('test', 'Warning');
        process.emitWarning('deprecated', 'DeprecationWarning');
    "#,
    );
    let result = Command::new(env!("CARGO_BIN_EXE_tuki"))
        .args(["--no-warnings", "--no-deprecation"])
        .arg(&script.0)
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    assert!(result.stderr.is_empty(), "{result:?}");
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "Warning");
}

#[test]
fn pending_deprecation_warns_for_buffer_calls_inside_node_modules() {
    let script = Script::new(
        r#"
        import vm from 'node:vm';

        vm.runInNewContext('Buffer(1)', { Buffer }, { filename: '/app/node_modules/x.js' });
    "#,
    );
    let run = |flags: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_tuki"))
            .args(flags)
            .arg(&script.0)
            .output()
            .unwrap()
    };

    let default = run(&[]);
    assert!(default.status.success(), "{default:?}");
    assert!(default.stderr.is_empty(), "{default:?}");

    let pending = run(&["--pending-deprecation", "--zero-fill-buffers"]);
    assert!(pending.status.success(), "{pending:?}");
    assert!(
        String::from_utf8_lossy(&pending.stderr).contains("[DEP0005] DeprecationWarning"),
        "{pending:?}"
    );
}

/// The global console writes natively until a script observes the process streams, then
/// through them. Output written both ways keeps its order.
#[test]
fn console_output_keeps_its_order_with_process_stream_writes() {
    let script = Script::new(
        r#"
        console.log('native');
        process.stdout.write('stream\n');
        console.log('after stream');
        process.stdout.cork();
        process.stdout.write('corked\n');
        console.log('while corked');
        process.nextTick(() => process.stdout.uncork());
        const write = process.stdout.write;
        process.stdout.write = (chunk) => write.call(process.stdout, `[${chunk.trim()}]\n`);
        setTimeout(() => console.log('hijacked'));
    "#,
    );

    let output = execute(env!("CARGO_BIN_EXE_tuki"), &script.0);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "native\nstream\nafter stream\ncorked\nwhile corked\n[hijacked]\n"
    );
}

// POSIX terminals write synchronously. Windows console writes are asynchronous and
// need a ConPTY test on Windows instead of this POSIX pseudo-terminal fixture.
#[cfg(unix)]
#[test]
fn terminal_stdio_writes_complete_before_forced_exit() {
    for name in ["stdout", "stderr"] {
        let script = Script::new(&format!(
            r#"
            const stream = process.{name};
            for (let index = 0; index < 100; index++) {{
                stream.write('Line ' + index + '\n');
            }}
            process.exit();
            "#,
        ));
        let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));
        command.arg(&script.0);
        let output = run_terminal_output(command, if name == "stdout" { 1 } else { 2 });
        let expected: String = (0..100).map(|index| format!("Line {index}\n")).collect();
        assert_eq!(output, expected, "{name}");
    }
}

const TLS_FIXTURES: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../tuki-runtime/tests/tls-fixtures"
);

fn fetch_from_test_ca(extra_ca_certs: Option<&Path>) -> Output {
    let source = format!(
        r#"
        import {{ serve }} from 'tuki:http';

        const server = serve({{
            hostname: '127.0.0.1',
            port: 0,
            tls: {{ cert: `{cert}`, key: `{key}` }},
            fetch: () => new Response('trusted'),
        }});

        try {{
            const response = await fetch(`https://127.0.0.1:${{server.port}}/`);
            console.log(await response.text());
        }} catch (error) {{
            console.log('rejected');
        }} finally {{
            await server.stop(true);
        }}
        "#,
        cert = fs::read_to_string(format!("{TLS_FIXTURES}/server.pem")).unwrap(),
        key = fs::read_to_string(format!("{TLS_FIXTURES}/server-key.pem")).unwrap(),
    );
    let script = Script::new(&source);
    let mut command = Command::new(env!("CARGO_BIN_EXE_tuki"));

    command.arg(&script.0).env_remove("NODE_EXTRA_CA_CERTS");
    if let Some(path) = extra_ca_certs {
        command.env("NODE_EXTRA_CA_CERTS", path);
    }

    execute_command_with_input(command, None)
}

#[test]
fn fetch_trusts_the_certificates_of_node_extra_ca_certs() {
    let ca = PathBuf::from(format!("{TLS_FIXTURES}/ca.pem"));

    let untrusted = fetch_from_test_ca(None);
    let trusted = fetch_from_test_ca(Some(&ca));

    assert!(untrusted.status.success(), "{untrusted:?}");
    assert_eq!(
        String::from_utf8_lossy(&untrusted.stdout).trim(),
        "rejected"
    );
    assert!(trusted.status.success(), "{trusted:?}");
    assert_eq!(String::from_utf8_lossy(&trusted.stdout).trim(), "trusted");
    assert!(trusted.stderr.is_empty(), "{trusted:?}");
}

#[test]
fn an_unreadable_node_extra_ca_certs_file_prints_a_warning() {
    let missing = std::env::temp_dir().join("tuki-missing-extra-ca-certs.pem");

    let output = fetch_from_test_ca(Some(&missing));
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "rejected");
    assert!(
        stderr.starts_with("Warning: Ignoring extra certs from `"),
        "{output:?}"
    );
    assert!(stderr.contains("load failed"), "{output:?}");
}
