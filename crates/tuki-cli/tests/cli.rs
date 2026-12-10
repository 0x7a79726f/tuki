use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

struct Script(PathBuf);

impl Script {
    fn new(source: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);

        loop {
            let directory = std::env::temp_dir().join(format!(
                "tuki-cli-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));

            match fs::create_dir(&directory) {
                Ok(()) => {
                    let path = directory.join("main.mjs");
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
    let mut child = Command::new(binary)
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);

    loop {
        if child.try_wait().unwrap().is_some() {
            return child.wait_with_output().unwrap();
        }

        if Instant::now() >= deadline {
            child.kill().unwrap();
            let output = child.wait_with_output().unwrap();
            panic!("CLI did not terminate: {output:?}");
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
    let output =
        Script::new("queueMicrotask(() => { throw new Error('microtask marker'); });").run();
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
            try { queueMicrotask(value); invalid.push('accepted'); }
            catch (error) { invalid.push(error.name); }
        }
        for (const value of [undefined, null, 0, 'code', {}]) {
            for (const operation of [() => readFile('absent', value), () => writeFile('absent', 'data', value), () => setTimeout(value)]) {
                try { operation(); invalid.push('accepted'); }
                catch (error) { invalid.push(error.name); }
            }
        }
        queueMicrotask(function() {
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
