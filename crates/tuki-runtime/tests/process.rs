#![cfg(feature = "standard")]

mod support;

use support::{Fixture, js_path, run};
use tuki_runtime::{ProcessConfig, Tuki, error::TukiError};

fn configured(config: ProcessConfig) -> Tuki {
    tuki_runtime::builder().state(config).build().unwrap()
}

async fn entry(runtime: &mut Tuki, name: &str, source: &str) -> Result<(), TukiError> {
    Fixture::new().run_entry(runtime, name, source).await
}

#[tokio::test]
async fn buffer_global_matches_node_descriptors_and_module_identity() {
    let fixture = Fixture::new();

    fixture.write(
        "identity.cjs",
        "module.exports = [require('buffer').Buffer, require('node:buffer').Buffer];",
    );

    let result = fixture
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.mjs",
            r#"
            import { Buffer as NodeBuffer } from 'node:buffer';
            import buffer from 'buffer';
            import { createRequire } from 'node:module';

            const require = createRequire(import.meta.url);
            const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');

            equal(typeof descriptor.get, 'function');
            equal(typeof descriptor.set, 'function');
            equal(descriptor.get.name, 'get');
            equal(descriptor.set.name, 'set');
            equal(descriptor.enumerable, false);
            equal(descriptor.configurable, true);

            const [bare, prefixed] = require('./identity.cjs');

            assert(Buffer === NodeBuffer, 'ESM named import');
            assert(Buffer === buffer.Buffer, 'ESM default import');
            assert(Buffer === bare, 'bare require');
            assert(Buffer === prefixed, 'prefixed require');

            const zeroed = Buffer.alloc(4);

            equal(zeroed.join(','), '0,0,0,0');
            equal(Buffer.allocUnsafe(3).length, 3);
            equal(Buffer.from('hi').toString('hex'), '6869');

            globalThis.Buffer = 1;

            const replaced = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');

            equal(Buffer, 1);
            equal(typeof replaced.get, 'function');
            assert(require('node:buffer').Buffer === NodeBuffer, 'module keeps its export');
        "#,
        )
        .await;

    result.unwrap();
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
async fn process_is_shared_by_the_global_imports_and_require() {
    let fixture = Fixture::new();

    fixture.write(
        "identity.cjs",
        "module.exports = [require('process'), require('node:process'), process];",
    );

    let result = fixture
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.mjs",
            r#"
            import processDefault, { env, nextTick, version } from 'node:process';
            import bare from 'process';
            import { createRequire } from 'node:module';

            const require = createRequire(import.meta.url);
            const [required, prefixed, commonjsGlobal] = require('./identity.cjs');
            const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'process');

            assert(process === processDefault, 'default import');
            assert(process === bare, 'bare import');
            assert(process === required, 'bare require');
            assert(process === prefixed, 'prefixed require');
            assert(process === commonjsGlobal, 'CommonJS global');
            assert(env === process.env, 'named env');
            assert(nextTick === process.nextTick, 'named nextTick');
            equal(version, process.version);

            equal(typeof descriptor.get, 'function');
            equal(descriptor.enumerable, false);
            equal(descriptor.configurable, true);
            equal(Object.prototype.toString.call(process), '[object process]');
        "#,
        )
        .await;

    result.unwrap();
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
async fn process_env_coerces_and_validates_like_node() {
    run(r#"
        process.env.OBJECT = {};
        process.env.UNDEFINED = undefined;

        equal(process.env.OBJECT, '[object Object]');
        equal(process.env.UNDEFINED, 'undefined');

        const descriptor = Object.getOwnPropertyDescriptor(process.env, 'OBJECT');

        assert(descriptor.writable && descriptor.enumerable && descriptor.configurable);

        assert(delete process.env.OBJECT, 'delete existing');
        assert(delete process.env.ABSENT, 'delete absent');
        assert(!('OBJECT' in process.env), 'deleted');

        let symbolError;

        try {
            process.env[Symbol('name')] = 1;
        } catch (error) {
            symbolError = error;
        }

        equal(symbolError.name, 'TypeError');

        let accessorError;

        try {
            Object.defineProperty(process.env, 'GETTER', {
                get() {
                    return 1;
                },
                enumerable: true,
                configurable: true,
            });
        } catch (error) {
            accessorError = error;
        }

        equal(accessorError.code, 'ERR_INVALID_OBJECT_DEFINE_PROPERTY');

        let readOnlyError;

        try {
            Object.defineProperty(process.env, 'READ_ONLY', { value: 1 });
        } catch (error) {
            readOnlyError = error;
        }

        equal(readOnlyError.code, 'ERR_INVALID_OBJECT_DEFINE_PROPERTY');
    "#)
    .await;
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
async fn process_timing_and_memory_values_are_well_formed() {
    run(r#"
        const start = process.hrtime();
        const startBigint = process.hrtime.bigint();

        equal(start.length, 2);
        assert(Number.isInteger(start[0]) && Number.isInteger(start[1]), 'integer hrtime');
        assert(start[1] < 1e9, 'nanoseconds below one second');
        equal(typeof startBigint, 'bigint');

        const difference = process.hrtime(start);

        assert(difference[0] >= 0 && difference[1] >= 0, 'monotonic difference');
        assert(process.hrtime.bigint() >= startBigint, 'monotonic bigint');
        assert(process.uptime() >= 0, 'uptime');

        const usage = process.memoryUsage();

        equal(Object.keys(usage).join(','), 'rss,heapTotal,heapUsed,external,arrayBuffers');
        assert(usage.rss > 0, 'host resident set size');
        assert(usage.heapUsed > 0 && usage.heapUsed <= usage.heapTotal, 'engine usage');
        assert(process.memoryUsage.rss() > 0, 'rss shortcut');
        equal(typeof process.cwd(), 'string');
        equal(typeof process.pid, 'number');
        equal(typeof process.ppid, 'number');

        const failures = [];

        for (const value of [1, [1], [1, 2, 3]]) {
            try {
                process.hrtime(value);
            } catch (error) {
                failures.push(error.code);
            }
        }

        equal(failures.join(','), 'ERR_INVALID_ARG_TYPE,ERR_OUT_OF_RANGE,ERR_OUT_OF_RANGE');
    "#)
    .await;
}

#[tokio::test]
async fn next_tick_validates_and_runs_callbacks_in_fifo_order() {
    // An ESM entry drains promise jobs before the first tick, as in Node.
    run(r#"
        const order = [];

        let invalid;

        try {
            process.nextTick(1);
        } catch (error) {
            invalid = error;
        }

        equal(invalid.code, 'ERR_INVALID_ARG_TYPE');
        equal(
            invalid.message,
            'The "callback" argument must be of type function. Received type number (1)',
        );

        process.nextTick(function (...values) {
            order.push(`first:${values.join('+')}:${this === undefined}`);
            process.nextTick(() => order.push('recursive'));
        }, 'a', 'b');
        process.nextTick(() => order.push('second'));
        Promise.resolve().then(() => order.push('promise'));

        let depth = 0;

        function recurse() {
            depth += 1;

            if (depth < 10000) {
                process.nextTick(recurse);
            }
        }

        process.nextTick(recurse);

        setTimeout(() => {
            equal(order.join(','), 'promise,first:a+b:true,second,recursive');
            equal(depth, 10000);
        }, 0);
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
async fn next_tick_keeps_the_runtime_alive_and_orders_against_host_callbacks() {
    run(r#"
        import { readFile } from 'node:fs/promises';

        const order = [];

        setImmediate(() => {
            order.push('immediate');
            Promise.resolve().then(() => order.push('immediate-promise'));
            process.nextTick(() => order.push('immediate-tick'));
        });

        await readFile(import.meta.filename);

        order.push('native');
        process.nextTick(() => order.push('native-tick'));
        Promise.resolve().then(() => order.push('native-promise'));

        await new Promise((resolve) => setTimeout(resolve, 5));

        equal(
            order.join(','),
            'immediate,immediate-tick,immediate-promise,native,native-promise,native-tick',
        );
    "#)
    .await;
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
