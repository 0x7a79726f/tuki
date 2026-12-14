//! CLI panic diagnostics. Real panics run in child processes started from this test
//! binary, so the hook never runs inside the parent test process.

#[path = "../src/panic.rs"]
#[allow(dead_code)]
mod panic;

use std::{
    fs,
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
};

const CHILD_MODE: &str = "TUKI_PANIC_TEST_CHILD";
const SECRET_VARIABLE: &str = "TUKI_PANIC_TEST_SECRET";
const SECRET: &str = "secret-value-that-must-not-be-printed";
const HEADLINE: &str = "Tuki has panicked";

/// Runs only as a child process. It installs the hook and panics in the requested way.
#[test]
fn child() {
    let Ok(mode) = std::env::var(CHILD_MODE) else {
        return;
    };

    panic::install();

    match mode.as_str() {
        "main" => {
            let reason = String::from("deliberate main thread panic");

            std::panic::panic_any(reason);
        }
        "worker" => {
            let worker = std::thread::Builder::new()
                .name("tuki-test-worker".into())
                .spawn(|| panic!("deliberate worker panic"))
                .unwrap();

            // The hook exits before the panic can be observed as an ordinary error.
            let _ = worker.join();

            println!("recovered after worker panic");
        }
        _ => {}
    }
}

fn run_child(mode: &str) -> Output {
    Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "child",
            "--nocapture",
            "--test-threads=1",
            SECRET,
        ])
        .env(CHILD_MODE, mode)
        .env(SECRET_VARIABLE, SECRET)
        .env_remove("RUST_BACKTRACE")
        .output()
        .unwrap()
}

#[test]
fn reports_are_readable_and_contain_build_and_panic_details() {
    let location = std::panic::Location::caller();
    let report = panic::Report {
        version: "1.2.3",
        commit: Some("0123456789abcdef0123456789abcdef01234567"),
        os: "linux",
        arch: "x86_64",
        thread: "main",
        message: "index out of bounds",
        location: Some(location),
        backtrace: &"   0: frame",
        engine: "LibJS",
        engine_version: "1.2.3",
        typescript: true,
        debug: false,
        dependencies: &[("tuki-core", Some("1.2.3")), ("tuki-runtime", None)],
    };
    let mut output = Vec::new();

    panic::write_report(&mut output, &report).unwrap();

    let output = String::from_utf8(output).unwrap();
    let expected_location = format!(
        "Location: {}:{}:{}",
        location.file(),
        location.line(),
        location.column()
    );

    for expected in [
        HEADLINE,
        panic::ISSUE_URL,
        "Version: 1.2.3",
        "Commit: 0123456789abcdef0123456789abcdef01234567",
        "Platform: linux x86_64",
        "Thread: main",
        "Message: index out of bounds",
        &expected_location,
        "Backtrace:\n   0: frame",
    ] {
        assert!(
            output.contains(expected),
            "missing {expected:?} in:\n{output}"
        );
    }

    assert!(output.is_ascii(), "{output}");
    assert!(output.lines().all(|line| line.len() <= 100), "{output}");
}

#[test]
fn unknown_commits_and_locations_are_reported_as_unknown() {
    let report = panic::Report {
        version: "1.2.3",
        commit: None,
        os: "macos",
        arch: "aarch64",
        thread: "<unnamed>",
        message: "Box<dyn Any>",
        location: None,
        backtrace: &"disabled backtrace",
        debug: false,
        typescript: true,
        engine: "LibJS",
        engine_version: "1.2.3",
        dependencies: &[("tuki-core", Some("1.2.3")), ("tuki-runtime", None)],
    };
    let mut output = Vec::new();

    panic::write_report(&mut output, &report).unwrap();

    let output = String::from_utf8(output).unwrap();

    assert!(output.contains("Commit: unknown"), "{output}");
    assert!(output.contains("Location: unknown"), "{output}");
}

#[test]
fn main_thread_panics_print_one_report_and_exit_with_failure() {
    let output = run_child("main");
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let commit = tuki_runtime::version::commit_hash().unwrap_or("unknown");

    assert_eq!(output.status.code(), Some(panic::EXIT_CODE), "{stderr}");
    assert_eq!(stderr.matches(HEADLINE).count(), 1, "{stderr}");
    assert!(stderr.contains(panic::ISSUE_URL), "{stderr}");
    assert!(stderr.contains(&format!("Version: {}", tuki_runtime::version::version())));
    assert!(stderr.contains(&format!("Commit: {commit}")), "{stderr}");
    assert!(stderr.contains(&format!(
        "Platform: {} {}",
        std::env::consts::OS,
        std::env::consts::ARCH
    )));
    assert!(
        stderr.contains("Message: deliberate main thread panic"),
        "{stderr}"
    );
    assert!(stderr.contains("Location: "), "{stderr}");
    assert!(
        stderr.replace('\\', "/").contains("tests/panic.rs:"),
        "{stderr}"
    );
    assert!(stderr.contains("Backtrace:"), "{stderr}");

    // Rust's default hook would also print this line.
    assert!(!stderr.contains("panicked at"), "{stderr}");
    assert!(
        !stderr.contains(SECRET) && !stdout.contains(SECRET),
        "{stderr}"
    );
}

#[test]
fn worker_thread_panics_terminate_the_process() {
    let output = run_child("worker");
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);

    assert_eq!(output.status.code(), Some(panic::EXIT_CODE), "{stderr}");
    assert!(stderr.contains("Thread: tuki-test-worker"), "{stderr}");
    assert!(
        stderr.contains("Message: deliberate worker panic"),
        "{stderr}"
    );
    assert!(!stdout.contains("recovered"), "{stdout}");
}

struct Script(PathBuf);

impl Script {
    fn new(name: &str, source: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);

        let directory = std::env::temp_dir().join(format!(
            "tuki-panic-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));

        fs::create_dir_all(&directory).unwrap();

        let path = directory.join(name);

        fs::write(&path, source).unwrap();

        Self(path)
    }

    fn run(&self) -> Output {
        Command::new(env!("CARGO_BIN_EXE_tuki"))
            .arg(&self.0)
            .output()
            .unwrap()
    }
}

impl Drop for Script {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.0.parent().unwrap());
    }
}

#[test]
fn javascript_failures_and_exits_do_not_trigger_the_hook() {
    let cases = [
        ("throw.mjs", "throw new Error('ordinary failure');", 1),
        (
            "reject.mjs",
            "Promise.reject(new TypeError('rejected'));",
            1,
        ),
        ("missing.mjs", "import './does-not-exist.mjs';", 1),
        ("private.mjs", "await import('tuki:crypto/ops');", 1),
        ("syntax.mjs", "export const = ;", 1),
        ("exit.mjs", "process.exit(7);", 7),
        ("stack.mjs", "function f() { f(); }\nf();", 1),
    ];

    for (name, source, expected) in cases {
        let output = Script::new(name, source).run();
        let stderr = String::from_utf8_lossy(&output.stderr);

        assert_eq!(output.status.code(), Some(expected), "{name}: {stderr}");
        assert!(!stderr.contains(HEADLINE), "{name}: {stderr}");
        assert!(!stderr.contains("panicked"), "{name}: {stderr}");
    }
}

#[cfg(feature = "typescript")]
#[test]
fn typescript_diagnostics_do_not_trigger_the_hook() {
    let output = Script::new("broken.ts", "const value: = 1;").run();
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert!(!stderr.contains(HEADLINE), "{stderr}");
}
