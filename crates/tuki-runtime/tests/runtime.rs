#![cfg(feature = "standard")]

mod support;

use std::time::Duration;

use support::Fixture;

#[path = "support/paths.rs"]
mod paths;
use paths::js_path;
use tuki_runtime::error::TukiError;

#[tokio::test]
async fn entrypoint_cannot_impersonate_a_builtin() {
    for name in [
        "node:fs",
        "tuki:core/ops",
        "tuki:core/bootstrap",
        "tuki:core/timers",
        "tuki:core/microtasks",
        "tuki:encoding/ops",
        "tuki:encoding/mod",
        "tuki:encoding/bytes",
        "tuki:webidl/interfaces",
        "tuki:webidl/conversions",
        "tuki:events/ops",
        "tuki:events/interfaces",
        "tuki:events/algorithms",
        "tuki:events/bootstrap",
        "tuki:structured-clone/ops",
        "tuki:structured-clone/bootstrap",
        "tuki:node/buffer",
        "tuki:timers/ops",
        "tuki:timers/mod",
        "tuki:fs/ops",
        "tuki:fs/helpers",
        "tuki:console/ops",
    ] {
        let mut runtime = tuki_runtime::builder().build().unwrap();
        let result = runtime
            .execute_main("import { print } from 'tuki:core/ops';", Some(name))
            .await;

        assert!(result.is_err(), "trusted identity accepted: {name}");
    }
}

#[tokio::test]
async fn unresolved_top_level_await_terminates() {
    for source in [
        "await new Promise(() => {});",
        r#"
            await new Promise((resolve) => {
                const id = setTimeout(resolve, 60000);

                clearTimeout(id);
            });
        "#,
    ] {
        let result = Fixture::new()
            .run_entry(
                &mut tuki_runtime::builder().build().unwrap(),
                "main.js",
                source,
            )
            .await;

        assert!(
            matches!(result, Err(TukiError::UnsettledTopLevelAwait)),
            "{result:?}"
        );
    }
}

#[tokio::test]
async fn rejected_top_level_await_and_callback_errors_are_preserved() {
    for source in [
        "await Promise.reject(new Error('test failure'));",
        r#"
            setImmediate(() => {
                throw new Error('test failure');
            });
        "#,
        "throw new Error('test failure');",
    ] {
        let result = Fixture::new()
            .run_entry(
                &mut tuki_runtime::builder().build().unwrap(),
                "main.js",
                source,
            )
            .await;

        assert!(result.unwrap_err().to_string().contains("test failure"));
    }
}

#[tokio::test]
async fn errors_cancel_host_work_and_stale_completions_are_ignored() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let first = Fixture::new();
    let result = first
        .run_entry(
            &mut runtime,
            "main.js",
            r#"
                setImmediate(() => {
                    throw new Error('first failure');
                });
                setImmediate(() => {
                    throw new Error('stale completion');
                });
                setInterval(() => {
                    throw new Error('cancelled interval');
                }, 60000);
            "#,
        )
        .await;

    assert!(result.unwrap_err().to_string().contains("first failure"));

    Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
    runtime.run_gc();
}

#[tokio::test]
async fn cancelling_execution_releases_host_work() {
    let fixture = Fixture::new();
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let result = tokio::time::timeout(
        Duration::from_millis(20),
        fixture.run_entry(
            &mut runtime,
            "main.js",
            r#"
                setInterval(() => {
                    throw new Error('orphan interval');
                }, 60000);
                await new Promise(() => {});
            "#,
        ),
    )
    .await;

    assert!(result.is_err());

    Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn independent_runtimes_keep_globals_modules_and_tasks_separate() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();
    let a = Fixture::new();
    let b = Fixture::new();
    let (a, b) = tokio::join!(
        a.run_entry(
            &mut first,
            "main.js",
            r#"
                import { AsyncLocalStorage } from 'node:async_hooks';
                globalThis.owner = 'a';
                const storage = new AsyncLocalStorage();
                await storage.run('first', async () => {
                    await new Promise((resolve) => setTimeout(resolve, 2));

                    equal(owner, 'a');
                    equal(storage.getStore(), 'first');
                });
                equal(storage.getStore(), undefined);
            "#
        ),
        b.run_entry(
            &mut second,
            "main.js",
            r#"
                import { AsyncLocalStorage } from 'node:async_hooks';
                assert(!('owner' in globalThis));
                globalThis.owner = 'b';
                const storage = new AsyncLocalStorage();
                await storage.run('second', async () => {
                    await new Promise((resolve) => setImmediate(resolve));

                    equal(owner, 'b');
                    equal(storage.getStore(), 'second');
                });
                equal(storage.getStore(), undefined);
            "#
        )
    );
    a.unwrap();
    b.unwrap();
}

#[test]
fn runtimes_on_separate_threads_run_concurrently_and_independently() {
    let threads: Vec<_> = (0..4)
        .map(|index| {
            std::thread::spawn(move || {
                let scheduler = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();

                scheduler.block_on(async move {
                    let mut runtime = tuki_runtime::builder().build().unwrap();
                    let source = format!(
                        r#"
                        globalThis.owner = {index};

                        const digests = await Promise.all(
                            Array.from({{ length: 8 }}, (_, item) => {{
                                const data = new Uint8Array(20000).fill(item);

                                return crypto.subtle.digest('SHA-256', data);
                            }}),
                        );

                        await new Promise((resolve) => setTimeout(resolve, 5));
                        equal(digests.length, 8);
                        equal(globalThis.owner, {index});
                    "#
                    );

                    Fixture::new()
                        .run_entry(&mut runtime, "main.mjs", &source)
                        .await
                        .unwrap();
                    runtime.run_gc();
                });
            })
        })
        .collect();

    for thread in threads {
        thread.join().unwrap();
    }
}

#[tokio::test]
async fn throwing_microtasks_report_exceptions_instead_of_promise_rejections() {
    let result = Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            r#"
                queueMicrotask(() => {
                    throw new Error('microtask failure');
                });
                setTimeout(() => {
                    throw new Error('orphan timeout');
                }, 60000);
            "#,
        )
        .await;

    assert!(
        matches!(result, Err(TukiError::Exception(ref message)) if message.contains("microtask failure"))
    );
}

#[tokio::test]
async fn unhandled_rejections_are_reported_at_microtask_checkpoints() {
    for source in [
        "Promise.reject(new Error('unhandled marker'));",
        r#"
            Promise.resolve().then(() => {
                throw new Error('unhandled marker');
            });
        "#,
        r#"
            setImmediate(() => {
                Promise.reject(new Error('unhandled marker'));
            });
        "#,
        r#"
            queueMicrotask(() => {
                Promise.reject(new Error('unhandled marker'));
            });
        "#,
        "new Promise((_, reject) => setTimeout(() => reject(new Error('unhandled marker')), 1));",
        "Promise.reject(new Error('unhandled marker')).then(() => {});",
    ] {
        let result = Fixture::new()
            .run_entry(
                &mut tuki_runtime::builder().build().unwrap(),
                "main.js",
                source,
            )
            .await;

        assert!(
            matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("unhandled marker")),
            "{result:?}"
        );
    }
}

#[tokio::test]
async fn a_handler_on_another_promise_does_not_hide_a_rejection() {
    let result = Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            r#"
                const reason = new Error('identity marker');

                Promise.reject(reason).catch(() => {});
                Promise.reject(reason);
            "#,
        )
        .await;

    assert!(
        matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("identity marker"))
    );
}

#[tokio::test]
async fn a_later_host_callback_is_too_late_to_handle_a_rejection() {
    let result = Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            r#"
                const promise = Promise.reject(new Error('late handler'));

                setImmediate(() => promise.catch(() => {}));
            "#,
        )
        .await;

    assert!(matches!(
        result,
        Err(TukiError::UnhandledPromiseRejection(_))
    ));
}

#[tokio::test]
async fn rejection_tracking_preserves_non_error_reasons_and_error_stacks() {
    for reason in [
        "'string marker'",
        "42",
        "undefined",
        "null",
        "Symbol('symbol marker')",
        "({ value: 42 })",
    ] {
        let result = Fixture::new()
            .run_entry(
                &mut tuki_runtime::builder().build().unwrap(),
                "main.js",
                &format!("Promise.reject({reason});"),
            )
            .await;

        assert!(
            matches!(result, Err(TukiError::UnhandledPromiseRejection(_))),
            "{result:?}"
        );
    }

    let result = Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            r#"
                function rejectHere() {
                    return Promise.reject(new Error('stack marker'));
                }

                rejectHere();
            "#,
        )
        .await;
    let message = result.unwrap_err().to_string();

    assert!(message.contains("stack marker"));
    assert!(message.contains("rejectHere"));
    assert!(message.contains("main.js"));
}

#[tokio::test]
async fn unhandled_native_failures_are_reported() {
    let fixture = Fixture::new();
    let result = fixture
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            &format!(
                r#"
                    import {{ readFile }} from 'fs/promises';
                    readFile({});
                "#,
                js_path(&fixture.path("absent.txt"))
            ),
        )
        .await;

    assert!(matches!(
        result,
        Err(TukiError::UnhandledPromiseRejection(_))
    ));
}

#[tokio::test]
async fn rejection_cleanup_allows_reuse_and_keeps_instances_independent() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();
    let result = Fixture::new()
        .run_entry(
            &mut first,
            "main.js",
            r#"
                Promise.reject(new Error('only first'));
                setInterval(() => {}, 60000);
            "#,
        )
        .await;

    assert!(matches!(
        result,
        Err(TukiError::UnhandledPromiseRejection(_))
    ));
    Fixture::new()
        .run_entry(
            &mut second,
            "main.js",
            "await new Promise(resolve => queueMicrotask(resolve));",
        )
        .await
        .unwrap();
    Fixture::new()
        .run_entry(
            &mut first,
            "main.js",
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
    first.run_gc();
    second.run_gc();
}

#[tokio::test]
async fn rejection_formatting_can_reenter_native_operations() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let result = Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            r#"
                const reason = new Error();

                Object.defineProperty(reason, 'message', {
                    get() {
                        setImmediate(() => {
                            throw new Error('cancelled getter task');
                        });
                        Promise.reject('nested rejection');

                        return 'getter marker';
                    },
                });
                Promise.reject(reason);
            "#,
        )
        .await;

    assert!(
        matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("getter marker"))
    );
    Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn throwing_error_getters_do_not_poison_the_context() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let result = Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            r#"
                const reason = new Error();

                Object.defineProperty(reason, 'message', {
                    get() {
                        throw new Error('message getter');
                    },
                });
                Object.defineProperty(reason, 'stack', {
                    get() {
                        throw new Error('stack getter');
                    },
                });
                Promise.reject(reason);
            "#,
        )
        .await;

    assert!(matches!(
        result,
        Err(TukiError::UnhandledPromiseRejection(_))
    ));
    Fixture::new()
        .run_entry(
            &mut runtime,
            "main.js",
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn repeated_embedded_execution_runs_each_source() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    runtime
        .execute_main("globalThis.runs = 1;", None)
        .await
        .unwrap();
    runtime
        .execute_main(
            r#"
                globalThis.runs++;
                if (runs !== 2) throw new Error('source was not evaluated');
            "#,
            None,
        )
        .await
        .unwrap();
    Fixture::new()
        .run_entry(&mut runtime, "main.js", "equal(globalThis.runs, 2);")
        .await
        .unwrap();
}

// Windows does not allow colons in file names.

#[tokio::test]
async fn syntax_and_imported_evaluation_errors_are_preserved() {
    let fixture = Fixture::new();
    fixture.write("broken.js", "throw new Error('dependency failure');");
    let result = fixture
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            "import './broken.js';",
        )
        .await;

    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("dependency failure")
    );

    let result = fixture
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            "const = ;",
        )
        .await;

    assert!(result.is_err());

    let result = tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(fixture.path("missing.js").to_str().unwrap())
        .await;

    assert!(matches!(
        result,
        Err(TukiError::Resolution(error)) if error.code == "ERR_MODULE_NOT_FOUND"
    ));
}

// Creating symlinks on Windows requires developer mode or elevated privileges.

#[tokio::test]
async fn the_first_remaining_rejection_is_reported() {
    let result = Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            r#"
                Promise.reject(new Error('handled first')).catch(() => {});
                Promise.reject(new Error('first remaining'));
                Promise.reject(new Error('last remaining'));
            "#,
        )
        .await;

    assert!(
        matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("first remaining"))
    );
}

#[tokio::test]
async fn timer_handles_control_runtime_liveness() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "unref.mjs",
            r#"
                import timers from 'node:timers';
                import { setTimeout as sleep } from 'node:timers/promises';
                equal(timers.setTimeout, setTimeout);
                for (const handle of [
                    setTimeout(() => { throw new Error('unreferenced timeout'); }, 60000),
                    setInterval(() => { throw new Error('unreferenced interval'); }, 60000),
                    setImmediate(() => { throw new Error('unreferenced immediate'); }),
                ]) {
                    equal(handle.hasRef(), true);
                    equal(handle.unref(), handle);
                    equal(handle.unref(), handle);
                    equal(handle.hasRef(), false);
                    equal(handle.ref(), handle);
                    equal(handle.ref(), handle);
                    equal(handle.hasRef(), true);
                    handle.unref();
                }
                sleep(60000, undefined, { ref: false });
            "#,
        )
        .await
        .unwrap();

    Fixture::new()
        .run_entry(
            &mut runtime,
            "referenced.mjs",
            r#"
                let fired = false;
                const immediate = setImmediate(() => { fired = true; });
                immediate.unref();
                await new Promise(resolve => setTimeout(resolve, 10).unref().ref());
                equal(fired, true);
                equal(immediate.hasRef(), false);
                equal(immediate.ref().hasRef(), false);

                const timeout = setTimeout(() => { throw new Error('cancelled'); }, 60000);
                clearTimeout(String(timeout));
                equal(timeout.hasRef(), true);
                equal(timeout.unref().hasRef(), false);

                const cancelled = setImmediate(() => { throw new Error('cancelled'); });
                clearImmediate(cancelled);
                equal(cancelled.hasRef(), false);

                const value = await new Promise(resolve => {
                    const interval = setInterval(() => {
                        equal(interval.hasRef(), true);
                        clearInterval(interval);
                        resolve(42);
                    }, 1);
                    interval.unref().ref();
                });
                equal(value, 42);
            "#,
        )
        .await
        .unwrap();
}
