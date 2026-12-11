#![cfg(feature = "standard")]

mod support;

use support::Fixture;

#[path = "support/paths.rs"]
mod paths;
use paths::js_path;

#[path = "support/execute.rs"]
mod execute;
use execute::run;
use tuki_runtime::{ProcessConfig, Tuki, error::TukiError};

fn configured(config: ProcessConfig) -> Tuki {
    tuki_runtime::builder().state(config).build().unwrap()
}

async fn entry(runtime: &mut Tuki, name: &str, source: &str) -> Result<(), TukiError> {
    Fixture::new().run_entry(runtime, name, source).await
}

#[tokio::test]
async fn minimal_runtimes_do_not_define_node_globals() {
    let mut runtime = Tuki::new().unwrap();

    runtime
        .execute_main(
            r#"
            if ('Buffer' in globalThis || 'process' in globalThis) {
                throw new Error('Node globals leaked into the minimal runtime');
            }
        "#,
            None,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn process_metadata_comes_from_the_embedder() {
    let mut runtime = configured(ProcessConfig {
        argv: vec!["/bin/host".into(), "/app/main.js".into(), "--flag".into()],
        argv0: "host".into(),
        exec_argv: vec!["--inspect".into()],
        exec_path: "/bin/host".into(),
        env: vec![
            ("NAME".into(), "first".into()),
            ("NAME".into(), "second".into()),
        ],
    });

    entry(
        &mut runtime,
        "main.mjs",
        r#"
        equal(process.argv.join(' '), '/bin/host /app/main.js --flag');
        equal(process.argv0, 'host');
        equal(process.execArgv.join(' '), '--inspect');
        equal(process.execPath, '/bin/host');
        equal(process.env.NAME, 'second');
        equal(Object.keys(process.env).length, 1);
    "#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn embedded_process_defaults_are_empty_and_isolated() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();

    entry(
        &mut first,
        "main.mjs",
        r#"
        equal(process.argv.length, 0);
        equal(process.argv0, '');
        equal(process.execPath, '');
        equal(Object.keys(process.env).length, 0);

        process.env.TUKI_ISOLATION_MARKER = 1;

        equal(process.env.TUKI_ISOLATION_MARKER, '1');
    "#,
    )
    .await
    .unwrap();

    entry(
        &mut second,
        "main.mjs",
        "equal(process.env.TUKI_ISOLATION_MARKER, undefined);",
    )
    .await
    .unwrap();

    assert!(std::env::var_os("TUKI_ISOLATION_MARKER").is_none());
}

#[tokio::test]
async fn process_versions_describe_tuki_and_quickjs() {
    run(r#"
        equal(process.version, `v${process.versions.tuki}`);
        equal(typeof process.versions.quickjs, 'string');
        equal(process.versions.node, undefined);
        equal(process.versions.v8, undefined);
        equal(process.release.name, 'tuki');

        const descriptor = Object.getOwnPropertyDescriptor(process, 'version');

        equal(descriptor.writable, false);
        equal(descriptor.enumerable, true);
    "#)
    .await;
}

#[tokio::test]
async fn next_tick_exceptions_fail_the_runtime_and_release_pending_ticks() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let error = entry(
        &mut runtime,
        "main.mjs",
        r#"
        process.nextTick(() => {
            throw new Error('tick marker');
        });
        process.nextTick(() => {
            globalThis.ranAfterFailure = true;
        });
    "#,
    )
    .await
    .unwrap_err();

    assert!(error.to_string().contains("tick marker"), "{error}");

    // The runtime remains usable and the pending tick from the failed run was dropped.
    entry(
        &mut runtime,
        "next.mjs",
        "equal(globalThis.ranAfterFailure, undefined);",
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn exit_is_uncatchable_and_cancels_pending_work() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let error = entry(
        &mut runtime,
        "main.mjs",
        r#"
        setTimeout(() => {
            globalThis.timerRan = true;
        }, 0);
        process.nextTick(() => {
            globalThis.tickRan = true;
        });

        try {
            process.exit(3);
        } catch {
            globalThis.caught = true;
        } finally {
            globalThis.finallyRan = true;
        }

        globalThis.continued = true;
    "#,
    )
    .await
    .unwrap_err();

    assert!(matches!(error, TukiError::Exit(3)), "{error}");

    entry(
        &mut runtime,
        "next.mjs",
        r#"
        for (const name of ['timerRan', 'tickRan', 'caught', 'finallyRan', 'continued']) {
            assert(globalThis[name] === undefined, name);
        }
    "#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn exit_escapes_async_functions_ticks_and_commonjs() {
    for (name, source, code) in [
        (
            "async.mjs",
            r#"
            (async () => {
                try {
                    await null;
                    process.exit(4);
                } catch {
                    console.log('caught');
                }
            })();
            setTimeout(() => {}, 1000);
            "#,
            4,
        ),
        ("tick.mjs", "process.nextTick(() => process.exit('5'));", 5),
        (
            "main.cjs",
            "process.exitCode = 6; require('node:process').exit();",
            6,
        ),
        ("negative.mjs", "process.exit(-1);", -1),
    ] {
        let mut runtime = tuki_runtime::builder().build().unwrap();
        let error = entry(&mut runtime, name, source).await.unwrap_err();

        assert!(
            matches!(error, TukiError::Exit(actual) if actual == code),
            "{name}: {error}"
        );
    }
}

#[tokio::test]
async fn exit_code_is_validated_and_reported_on_normal_completion() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    entry(
        &mut runtime,
        "main.mjs",
        r#"
        const failures = [];

        for (const value of ['x', true, 1.5, '1.5', {}]) {
            try {
                process.exitCode = value;
            } catch (error) {
                failures.push(error.code);
            }
        }

        equal(
            failures.join(','),
            'ERR_INVALID_ARG_TYPE,ERR_INVALID_ARG_TYPE,ERR_OUT_OF_RANGE,ERR_OUT_OF_RANGE,' +
                'ERR_INVALID_ARG_TYPE',
        );

        process.exitCode = ' 7';

        equal(process.exitCode, 7);

        process.exitCode = 2 ** 40;

        equal(process.exitCode, 0);

        process.exitCode = '9';
    "#,
    )
    .await
    .unwrap();

    assert_eq!(runtime.exit_code(), Some(9));
}

#[tokio::test]
async fn process_cwd_reports_the_host_working_directory() {
    let cwd = std::env::current_dir().unwrap();

    run(&format!("equal(process.cwd(), {});", js_path(&cwd))).await;
}

#[tokio::test]
async fn process_versions_report_the_build_commit_from_rust_metadata() {
    let version = tuki_runtime::version::version();
    let commit = match tuki_runtime::version::commit_hash() {
        Some(hash) => {
            assert!(matches!(hash.len(), 40 | 64), "{hash}");
            assert!(
                hash.bytes()
                    .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')),
                "{hash}"
            );

            format!("'{hash}'")
        }
        None => "undefined".to_owned(),
    };

    run(&format!(
        r#"
        equal(process.versions.tuki, '{version}');
        equal(process.versions.tukiCommitHash, {commit});
        equal('tukiCommitHash' in process.versions, {commit} !== undefined);
    "#
    ))
    .await;
}
