use std::{
    ffi::OsStr,
    fs,
    io::Read,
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
    let mut child = Command::new(binary)
        .arg(path)
        .args(arguments)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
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

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_microtask_and_timer_behavior_matches() {
    let script = Script::new(
        r#"
            import { readFile, writeFile } from 'node:fs';

            const order = [];
            const invalid = [];

            for (const value of [undefined, null, 0, 'code', {}]) {
                try {
                    queueMicrotask(value);
                    invalid.push('accepted');
                } catch (error) {
                    invalid.push(error.name);
                }
            }

            for (const value of [undefined, null, 0, 'code', {}]) {
                for (const operation of [
                    () => readFile('absent', value),
                    () => writeFile('absent', 'data', value),
                    () => setTimeout(value),
                ]) {
                    try {
                        operation();
                        invalid.push('accepted');
                    } catch (error) {
                        invalid.push(error.name);
                    }
                }
            }
            queueMicrotask(function () {
                order.push(`microtask:${this === undefined}:${arguments.length}`);
                queueMicrotask(() => order.push('nested'));
            });
            Promise.resolve().then(() => order.push('promise'));
            queueMicrotask(() => order.push('second'));

            const cancelled = setImmediate(() => order.push('cancelled'));

            clearImmediate(cancelled);
            setImmediate(() => {
                order.push('host');
                queueMicrotask(() => order.push('after host'));
            });
            setImmediate(() => console.log(JSON.stringify({ order, invalid })));
        "#,
    );
    let node = execute("node", &script.0);
    let tuki = script.run();

    assert!(node.status.success(), "Node: {node:?}");
    assert!(tuki.status.success(), "Tuki: {tuki:?}");
    assert_eq!(tuki.stdout, node.stdout);
    assert!(tuki.stderr.is_empty());
}

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_encoding_and_buffer_behavior_matches() {
    let script = Script::new(include_str!(
        "../../tuki-runtime/tests/fixtures/encoding-differential.mjs"
    ));
    let node = execute("node", &script.0);
    let tuki = script.run();

    assert!(node.status.success(), "Node: {node:?}");
    assert!(tuki.status.success(), "Tuki: {tuki:?}");
    let node = String::from_utf8(node.stdout).unwrap();
    let tuki = String::from_utf8(tuki.stdout).unwrap();

    assert_eq!(node.lines().count(), tuki.lines().count());
    for (expected, actual) in node.lines().zip(tuki.lines()) {
        assert_eq!(actual, expected);
    }
}

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_crypto_behavior_matches() {
    let script = Script::new(include_str!(
        "../../tuki-runtime/tests/fixtures/crypto-differential.mjs"
    ));
    let node = execute("node", &script.0);
    let tuki = script.run();

    assert!(node.status.success(), "Node: {node:?}");
    assert!(tuki.status.success(), "Tuki: {tuki:?}");
    let node = String::from_utf8(node.stdout).unwrap();
    let tuki = String::from_utf8(tuki.stdout).unwrap();

    assert_eq!(node.lines().count(), tuki.lines().count());
    for (expected, actual) in node.lines().zip(tuki.lines()) {
        assert_eq!(actual, expected);
    }
}

fn copy_directory(source: &Path, target: &Path) {
    fs::create_dir_all(target).unwrap();

    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        let destination = target.join(entry.file_name());

        if entry.file_type().unwrap().is_dir() {
            copy_directory(&entry.path(), &destination);
        } else {
            fs::copy(entry.path(), destination).unwrap();
        }
    }
}

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_commonjs_interop_behavior_matches() {
    let script = Script::new("");
    let directory = script.0.parent().unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tuki-runtime/tests/fixtures/commonjs-differential");

    copy_directory(&fixture, directory);

    for entry in ["main.mjs", "main.cjs"] {
        let path = directory.join(entry);
        let node = execute("node", &path);
        let tuki = execute(env!("CARGO_BIN_EXE_tuki"), &path);

        assert!(node.status.success(), "Node {entry}: {node:?}");
        assert!(tuki.status.success(), "Tuki {entry}: {tuki:?}");

        let node = String::from_utf8(node.stdout).unwrap();
        let tuki = String::from_utf8(tuki.stdout).unwrap();

        assert_eq!(node.lines().count(), tuki.lines().count(), "{entry}");

        for (expected, actual) in node.lines().zip(tuki.lines()) {
            assert_eq!(actual, expected, "{entry}");
        }
    }
}

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_filesystem_binary_behavior_matches() {
    let script = Script::new("");
    let path = script.0.with_file_name("binary.bin");
    let path = format!(
        "'{}'",
        path.to_str()
            .unwrap()
            .replace('\\', "\\\\")
            .replace('\'', "\\'")
    );
    fs::write(
        &script.0,
        include_str!("../../tuki-runtime/tests/fixtures/filesystem-encoding-differential.mjs")
            .replace("__PATH__", &path),
    )
    .unwrap();
    let node = execute("node", &script.0);
    let tuki = script.run();

    assert!(node.status.success(), "Node: {node:?}");
    assert!(tuki.status.success(), "Tuki: {tuki:?}");
    let node = String::from_utf8(node.stdout).unwrap();
    let tuki = String::from_utf8(tuki.stdout).unwrap();

    assert_eq!(node.lines().count(), tuki.lines().count());
    for (expected, actual) in node.lines().zip(tuki.lines()) {
        assert_eq!(actual, expected);
    }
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
        assert!(stderr.contains("main.ts:4:15"), "{stderr}");
    }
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
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_package_resolution_and_json_behavior_matches() {
    let script = Script::new(
        r###"
        import value from 'fixture';
        import patterned from 'fixture/feature/value';
        import config from 'fixture/config' with { type: 'json' };
        import self from 'application/value';
        import internal from '#value';

        console.log(JSON.stringify([value, patterned, config.answer, self, internal]));

        for (const specifier of [
            'fixture',
            'fixture/feature/value',
            '#value',
            './does-not-exist.mjs',
            './directory',
            './value.mjs?query#fragment',
        ]) {
            console.log(import.meta.resolve(specifier));
        }

        for (const [specifier, options] of [
            ['fixture/private.mjs', undefined],
            ['fixture/config?query', undefined],
            ['fixture?query', undefined],
            ['#value?query', undefined],
            ['not-installed', undefined],
            ['#missing', undefined],
            ['./value', undefined],
            ['./directory', undefined],
            ['fixture/config', undefined],
            ['fixture/config', { with: { type: 'unknown' } }],
            ['./uncached.json', { with: { type: 'json', unsupported: 'x' } }],
            ['./value.mjs', { with: { type: 'json' } }],
        ]) {
            try {
                await import(specifier, options);
                console.log('unexpected success');
            } catch (error) {
                console.log(error.name + ':' + error.code);
            }
        }

        const first = await import('./value.mjs');
        const empty = await import('./value.mjs', { with: {} });
        const query = await import('./value.mjs?query');
        const again = await import('./value.mjs?query');
        const fragment = await import('./value.mjs#fragment');
        const json = await import('fixture/config', { with: { type: 'json' } });

        console.log(JSON.stringify([
            first === empty,
            query === again,
            first !== query,
            first !== fragment,
            json.default === config,
        ]));
    "###,
    );
    let directory = script.0.parent().unwrap();
    let write = |name: &str, source: &str| {
        let path = directory.join(name);

        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, source).unwrap();
    };

    write(
        "package.json",
        r###"
        {
            "name": "application",
            "type": "module",
            "exports": { "./value": "./value.mjs" },
            "imports": { "#value": "./value.mjs" }
        }
    "###,
    );
    write("value.mjs", "export default 7;");
    write("uncached.json", "{}");
    write("directory/index.mjs", "export default true;");
    write(
        "node_modules/fixture/package.json",
        r###"
        {
            "type": "module",
            "exports": {
                ".": { "import": "./value.mjs", "require": "./require.cjs" },
                "./feature/*": "./features/*.mjs",
                "./config": "./config.json"
            }
        }
    "###,
    );
    write("node_modules/fixture/value.mjs", "export default 42;");
    write(
        "node_modules/fixture/features/value.mjs",
        "export default 'pattern';",
    );
    write("node_modules/fixture/config.json", r#"{ "answer": 9 }"#);
    write(
        "node_modules/fixture/private.mjs",
        "export default 'private';",
    );
    write("node_modules/fixture/require.cjs", "module.exports = 1;");

    let expected = execute("node", &script.0);
    let actual = script.run();

    assert!(expected.status.success(), "{expected:?}");
    assert!(actual.status.success(), "{actual:?}");
    assert_eq!(
        String::from_utf8_lossy(&actual.stdout),
        String::from_utf8_lossy(&expected.stdout),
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

/// Checks whose results depend on runtime APIs outside the module system.
const NPM_KNOWN_DIFFERENCES: [&str; 1] = [
    // jose clones JWT claims with structuredClone(), which is not implemented.
    "jose JWT claims",
];

#[test]
#[ignore = "requires Node.js and `pnpm test:npm` to install the pinned packages"]
fn npm_packages_behave_like_node() {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/npm-smoke");

    assert!(
        directory.join("node_modules").is_dir(),
        "Run `pnpm test:npm` to install the smoke packages"
    );

    for entry in ["smoke.mjs", "smoke.cjs"] {
        let path = directory.join(entry);
        let node = execute("node", &path);
        let tuki = execute(env!("CARGO_BIN_EXE_tuki"), &path);

        assert!(node.status.success(), "Node {entry}: {node:?}");
        assert!(tuki.status.success(), "Tuki {entry}: {tuki:?}");

        let node = String::from_utf8(node.stdout).unwrap();
        let tuki = String::from_utf8(tuki.stdout).unwrap();

        assert_eq!(node.lines().count(), tuki.lines().count(), "{entry}");

        for (expected, actual) in node.lines().zip(tuki.lines()) {
            let known_difference = NPM_KNOWN_DIFFERENCES
                .iter()
                .any(|name| expected.contains(&format!(r#""name":"{name}""#)));

            if known_difference {
                assert_ne!(
                    actual, expected,
                    "{entry}: remove the fixed known difference"
                );
            } else {
                assert_eq!(actual, expected, "{entry}");
            }
        }
    }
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
fn run_in_terminal(mut command: Command) -> String {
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
    let mut child = command
        .stdin(Stdio::null())
        .stdout(terminal)
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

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

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_next_tick_ordering_matches() {
    let script = Script::new("");
    let directory = script.0.parent().unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tuki-runtime/tests/fixtures/next-tick-differential");

    copy_directory(&fixture, directory);

    for entry in ["main.cjs", "main.mjs"] {
        let path = directory.join(entry);
        let node = execute("node", &path);
        let tuki = execute(env!("CARGO_BIN_EXE_tuki"), &path);

        assert!(node.status.success(), "Node {entry}: {node:?}");
        assert!(tuki.status.success(), "Tuki {entry}: {tuki:?}");
        assert_eq!(
            String::from_utf8_lossy(&tuki.stdout),
            String::from_utf8_lossy(&node.stdout),
            "{entry}"
        );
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
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_process_exit_behavior_matches() {
    let script = Script::with_extension(EXIT_SCENARIOS, "cjs");

    for mode in EXIT_MODES {
        let node = execute_with_arguments("node", &script.0, &[mode]);
        let tuki = execute_with_arguments(env!("CARGO_BIN_EXE_tuki"), &script.0, &[mode]);

        assert_eq!(tuki.status.code(), node.status.code(), "{mode}");
        assert_eq!(tuki.stdout, node.stdout, "{mode}");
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
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn node_module_interop_edge_cases_match() {
    for (scenario, entry, _) in MODULE_STABILITY_SCENARIOS {
        if scenario == "concurrent-dynamic" {
            continue;
        }

        let path = module_stability_fixture(scenario).join(entry);
        let node = execute("node", &path);
        let tuki = execute(env!("CARGO_BIN_EXE_tuki"), &path);

        assert!(node.status.success(), "Node {scenario}: {node:?}");
        assert_eq!(tuki.status.code(), Some(0), "{scenario}: {tuki:?}");
        assert_eq!(tuki.stdout, node.stdout, "{scenario}");
    }
}
