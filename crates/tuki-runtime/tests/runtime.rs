#![cfg(feature = "standard")]

mod support;

use std::time::Duration;

use support::{Fixture, js_path, run};
use tuki_runtime::error::TukiError;

#[tokio::test]
async fn builtin_aliases_have_one_identity() {
    run(r#"
        for (const name of ['console', 'fs', 'fs/promises', 'timers', 'timers/promises', 'util']) {
            equal(await import(name), await import(`node:${name}`));
        }

        const timers = await import('node:timers');

        equal(timers.setTimeout, globalThis.setTimeout);
        equal(timers.default.setImmediate, setImmediate);
    "#)
    .await;
}

#[tokio::test]
async fn filesystem_resolution_caching_cycles_and_dynamic_imports() {
    let fixture = Fixture::new();
    let dependency = fixture.write(
        "nested/dep.js",
        r#"
            globalThis.loads = (globalThis.loads || 0) + 1;

            export const value = 42;
        "#,
    );
    fixture.write(
        "a.js",
        r#"
            import { b } from './b.js';

            export const a = 10;
            export const result = () => a + b;
        "#,
    );
    fixture.write(
        "b.js",
        r#"
            import { a } from './a.js';

            export const b = 20;
            export const getA = () => a;
        "#,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &format!(
                r#"
                    import * as relative from './nested/dep.js';
                    import * as normalized from './nested/../nested/dep.js';
                    import {{ result }} from './a.js';

                    equal(relative, normalized);
                    equal(relative, await import({}));
                    equal(relative.value, 42);
                    equal(globalThis.loads, 1);
                    equal(result(), 30);
                "#,
                js_path(&dependency)
            ),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn unsupported_and_missing_modules_reject() {
    run(r#"
        for (const name of [
            'unknown-package',
            'node:missing',
            'tuki:missing',
            './absent.js',
            './missing',
        ]) {
            let failed = false;

            try {
                await import(name);
            } catch (error) {
                failed = true;

                assert(error instanceof Error);
            }

            assert(failed, name);
        }
    "#)
    .await;
}

#[tokio::test]
async fn private_modules_are_denied_even_when_cached() {
    for name in [
        "tuki:core/ops",
        "tuki:core/primordials",
        "tuki:core/bootstrap",
        "tuki:core/timers",
        "tuki:core/microtasks",
        "tuki:encoding/ops",
        "tuki:encoding/mod",
        "tuki:encoding/bytes",
        "tuki:node/buffer",
        "tuki:timers/ops",
        "tuki:timers/mod",
        "tuki:fs/ops",
        "tuki:fs/helpers",
        "tuki:console/ops",
    ] {
        let fixture = Fixture::new();
        let result = fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                &format!("import '{name}';"),
            )
            .await;

        assert!(result.is_err(), "static import allowed {name}");
    }

    run(r#"
        await import('node:fs');

        for (const name of [
            'tuki:core/ops',
            'tuki:core/primordials',
            'tuki:core/bootstrap',
            'tuki:core/timers',
            'tuki:core/microtasks',
            'tuki:encoding/ops',
            'tuki:encoding/mod',
            'tuki:encoding/bytes',
            'tuki:node/buffer',
            'tuki:timers/ops',
            'tuki:timers/mod',
            'tuki:fs/ops',
            'tuki:fs/helpers',
            'tuki:console/ops',
            'core/ops',
            'tuki:core/../core/ops',
        ]) {
            let denied = false;

            try {
                await import(name);
            } catch {
                denied = true;
            }

            assert(denied, name);
        }

        const fs = await import('fs');

        assert(!('readFileAsync' in fs));
    "#)
    .await;
}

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
async fn imported_top_level_await_drives_native_work() {
    let fixture = Fixture::new();
    fixture.write(
        "dependency.js",
        r#"
            import { setTimeout } from 'timers/promises';

            export const value = await setTimeout(1, 42);
        "#,
    );
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                import { value } from './dependency.js';

                equal(value, 42);
                equal(await Promise.resolve(123), 123);
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn asynchronous_fs_concurrency_errors_and_unawaited_work() {
    let fixture = Fixture::new();
    fixture.write("data.txt", "hello");
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &r#"
                import { readFile, writeFile } from 'node:fs/promises';
                import { readFileSync } from 'fs';

                const path = __PATH__;
                const values = await Promise.all(
                    Array.from({ length: 20 }, () => readFile(path, 'utf8')),
                );

                assert(values.every((value) => value === 'hello'));

                for (const [target, encoding] of [
                    [path + '.missing', 'utf8'],
                    [path, 'unknown'],
                ]) {
                    let rejected = false;

                    try {
                        await readFile(target, encoding);
                    } catch (error) {
                        rejected = true;

                        assert(error instanceof Error);
                    }

                    assert(rejected);
                }
                await writeFile(path, 'updated');

                equal(readFileSync(path, 'utf8'), 'updated');
                writeFile(path + '.out', 'unawaited');
            "#
            .replace("__PATH__", &js_path(&fixture.path("data.txt"))),
        )
        .await
        .unwrap();

    assert_eq!(
        std::fs::read_to_string(fixture.path("data.txt.out")).unwrap(),
        "unawaited"
    );
}

#[tokio::test]
async fn native_callbacks_can_reenter_the_scheduler() {
    let fixture = Fixture::new();
    fixture.write("data.txt", "callback");
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &r#"
                import { readFile } from 'node:fs';

                const path = __PATH__;

                await new Promise((resolve, reject) => {
                    readFile(path, 'utf8', (error, value) => {
                        if (error) return reject(error);

                        equal(value, 'callback');
                        readFile(path, 'utf8', (error, again) => {
                            if (error) return reject(error);

                            equal(again, value);
                            setImmediate(resolve);
                        });
                    });
                });
            "#
            .replace("__PATH__", &js_path(&fixture.path("data.txt"))),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn timers_arguments_cancellation_and_reentry() {
    run(r#"
        const calls = [];
        const cancelled = setImmediate(() => {
            throw new Error('stale immediate');
        });

        clearImmediate(cancelled);
        clearImmediate(cancelled);

        const timeout = setTimeout(() => {
            throw new Error('cancelled timeout');
        }, 60000);

        clearInterval(String(timeout));

        const interval = setInterval(() => {
            throw new Error('cancelled interval');
        }, 60000);

        clearTimeout(interval);

        for (const value of [undefined, null, NaN, -1, 0, 0xffffffff + 1, 1.5]) {
            clearTimeout(value);
            clearInterval(value);
            clearImmediate(value);
        }
        await new Promise((resolve) =>
            setTimeout(
                function (a, b) {
                    equal(this, globalThis);
                    equal(a, 'a');
                    equal(b, 42);

                    const id = setInterval(() => {
                        calls.push('interval');
                        clearInterval(id);
                        setImmediate(resolve);
                    }, 1);
                },
                1,
                'a',
                42,
            ),
        );

        equal(calls.join(','), 'interval');
    "#)
    .await;
}

#[tokio::test]
async fn timers_validate_callbacks_and_normalize_delays() {
    run(r#"
        for (const schedule of [setTimeout, setInterval, setImmediate]) {
            for (const callback of [undefined, null, 'code', 42, {}]) {
                let threw = false;

                try {
                    schedule(callback);
                } catch (error) {
                    threw = true;

                    assert(error instanceof TypeError);
                }

                assert(threw);
            }
        }
        await Promise.all(
            [NaN, Infinity, -Infinity, -10, 0, 0.5, 2147483648, '1', 1.9].map(
                (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
            ),
        );

        let threw = false;

        try {
            setTimeout(() => {}, Symbol());
        } catch (error) {
            threw = true;

            assert(error instanceof TypeError);
        }

        assert(threw);
    "#)
    .await;
}

#[tokio::test]
async fn promise_timers_and_interval_cleanup() {
    run(r#"
        import {
            setTimeout as delay,
            setImmediate as immediate,
            setInterval as interval,
            scheduler,
        } from 'timers/promises';

        equal(await delay(1, 42), 42);
        equal(await immediate('ok'), 'ok');
        equal(await scheduler.wait(1), undefined);
        equal(await scheduler.yield(), undefined);

        let count = 0;

        for await (const value of interval(1, 'tick')) {
            equal(value, 'tick');
            if (++count === 3) break;
        }

        equal(count, 3);
    "#)
    .await;
}

#[tokio::test]
async fn promise_jobs_drain_initially_and_between_every_host_callback() {
    run(r#"
        const order = [];

        Promise.resolve().then(() => {
            order.push('initial');
            setImmediate(() => order.push('nested host'));
        });
        setImmediate(() => {
            order.push('first');
            Promise.resolve().then(() => order.push('microtask'));
        });
        setImmediate(() => {
            equal(order.join(','), 'initial,first,microtask');
            order.push('second');
        });
        setImmediate(() =>
            Promise.resolve().then(() => {
                equal(order.join(','), 'initial,first,microtask,second');
            }),
        );
    "#)
    .await;
}

#[tokio::test]
async fn microtask_checkpoints_survive_multiple_dispatch_batches() {
    run(r#"
        let completed = 0;

        for (let i = 0; i < 1025; i++) {
            setImmediate(() => {
                equal(completed, i);
                Promise.resolve().then(() => {
                    completed++;
                });
            });
        }
        setImmediate(() => equal(completed, 1025));
    "#)
    .await;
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
            .run(&mut tuki_runtime::builder().build().unwrap(), source)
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
            .run(&mut tuki_runtime::builder().build().unwrap(), source)
            .await;

        assert!(result.unwrap_err().to_string().contains("test failure"));
    }
}

#[tokio::test]
async fn errors_cancel_host_work_and_stale_completions_are_ignored() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let first = Fixture::new();
    let result = first
        .run(
            &mut runtime,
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
        .run(
            &mut runtime,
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
        fixture.run(
            &mut runtime,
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
        .run(
            &mut runtime,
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
        a.run(
            &mut first,
            r#"
                globalThis.owner = 'a';
                await new Promise((resolve) => setTimeout(resolve, 2));

                equal(owner, 'a');
            "#
        ),
        b.run(
            &mut second,
            r#"
                assert(!('owner' in globalThis));
                globalThis.owner = 'b';
                await new Promise((resolve) => setImmediate(resolve));

                equal(owner, 'b');
            "#
        )
    );
    a.unwrap();
    b.unwrap();
}

#[tokio::test]
async fn idle_promises_do_not_keep_runtime_alive() {
    run(r#"
        new Promise(() => {});
        Promise.resolve().then(() => setImmediate(() => {}));
    "#)
    .await;
}

#[tokio::test]
async fn queue_microtask_uses_the_engine_job_queue() {
    run(r#"
        const order = ['sync'];

        equal(
            queueMicrotask(() => {
                order.push('microtask');
                queueMicrotask(() => order.push('nested'));
            }),
            undefined,
        );
        Promise.resolve().then(() => order.push('promise'));
        queueMicrotask(function () {
            equal(this, undefined);
            equal(arguments.length, 0);
            order.push('second');
        }, 'ignored');

        equal(order.join(','), 'sync');
        setImmediate(() => equal(order.join(','), 'sync,microtask,promise,second,nested'));

        const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'queueMicrotask');

        assert(descriptor.writable && descriptor.configurable && !descriptor.enumerable);
        equal(queueMicrotask.length, 1);
    "#)
    .await;
}

#[tokio::test]
async fn queue_microtask_validates_callbacks_synchronously() {
    run(r#"
        for (const callback of [undefined, null, 0, 'code', {}, Symbol()]) {
            let threw = false;

            try {
                queueMicrotask(callback);
            } catch (error) {
                threw = true;

                assert(error instanceof TypeError);
            }

            assert(threw);
        }

        let called = false;

        queueMicrotask(
            new Proxy(() => {
                called = true;
            }, {}),
        );
        await new Promise((resolve) => queueMicrotask(resolve));

        assert(called);
    "#)
    .await;
}

#[tokio::test]
async fn queue_microtask_does_not_depend_on_mutable_promise_intrinsics() {
    run(r#"
        const OriginalError = Error;
        const originalThen = Promise.prototype.then;

        globalThis.Promise = null;
        globalThis.TypeError = null;
        originalThen.call = () => {
            throw new OriginalError('mutated call');
        };
        originalThen.bind = () => {
            throw new OriginalError('mutated bind');
        };

        let finished = false;

        queueMicrotask(() => {
            finished = true;
        });
        setImmediate(() => {
            if (!finished) throw new OriginalError('microtask did not run');
        });

        let rejected = false;

        try {
            queueMicrotask(null);
        } catch {
            rejected = true;
        }
        if (!rejected) throw new OriginalError('validation lost');
    "#)
    .await;
}

#[tokio::test]
async fn queue_microtask_can_resolve_top_level_await_and_schedule_host_work() {
    run(r#"
        const value = await new Promise((resolve) =>
            queueMicrotask(() => {
                setImmediate(() => queueMicrotask(() => resolve(42)));
            }),
        );

        equal(value, 42);
    "#)
    .await;
}

#[tokio::test]
async fn throwing_microtasks_report_exceptions_instead_of_promise_rejections() {
    let result = Fixture::new()
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
            .run(&mut tuki_runtime::builder().build().unwrap(), source)
            .await;

        assert!(
            matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("unhandled marker")),
            "{result:?}"
        );
    }
}

#[tokio::test]
async fn handlers_attached_within_the_checkpoint_suppress_reporting() {
    run(r#"
        Promise.reject('sync').catch(() => {});

        const inPromise = Promise.reject('promise');

        Promise.resolve().then(() => inPromise.catch(() => {}));

        const inMicrotask = Promise.reject('microtask');

        queueMicrotask(() => queueMicrotask(() => inMicrotask.catch(() => {})));
        await Promise.resolve();
        setImmediate(() => {
            const promise = Promise.reject('callback');

            queueMicrotask(() => promise.catch(() => {}));
        });
    "#)
    .await;
}

#[tokio::test]
async fn a_handler_on_another_promise_does_not_hide_a_rejection() {
    let result = Fixture::new()
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                &format!("Promise.reject({reason});"),
            )
            .await;

        assert!(
            matches!(result, Err(TukiError::UnhandledPromiseRejection(_))),
            "{result:?}"
        );
    }

    let result = Fixture::new()
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
        .run(
            &mut first,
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
        .run(
            &mut second,
            "await new Promise(resolve => queueMicrotask(resolve));",
        )
        .await
        .unwrap();
    Fixture::new()
        .run(
            &mut first,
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
        .run(
            &mut runtime,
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
        .run(
            &mut runtime,
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn throwing_error_getters_do_not_poison_the_context() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let result = Fixture::new()
        .run(
            &mut runtime,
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
        .run(
            &mut runtime,
            "await new Promise(resolve => setImmediate(resolve));",
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn filesystem_callbacks_use_captured_promise_methods() {
    let fixture = Fixture::new();
    fixture.write("data.txt", "captured");
    let result = fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &r#"
                import { readFile } from 'fs';

                const path = __PATH__;

                Promise.prototype.then = () => {
                    throw new Error('mutated then');
                };
                await new Promise((resolve, reject) =>
                    readFile(path, 'utf8', (error, value) => {
                        if (error) return reject(error);

                        equal(value, 'captured');
                        resolve();
                    }),
                );
            "#
            .replace("__PATH__", &js_path(&fixture.path("data.txt"))),
        )
        .await;
    result.unwrap();
}

#[tokio::test]
async fn filesystem_callback_validation_precedes_native_work() {
    run(r#"
        import { readFile, writeFile } from 'fs';

        for (const callback of [undefined, null, 1, {}]) {
            for (const operation of [
                () => readFile('absent', callback),
                () => writeFile('absent', 'value', callback),
            ]) {
                let rejected = false;

                try {
                    operation();
                } catch (error) {
                    rejected = error instanceof TypeError;
                }

                assert(rejected);
            }
        }
    "#)
    .await;
}

#[tokio::test]
async fn lazily_loaded_promise_timers_use_captured_intrinsics() {
    run(r#"
        Promise.withResolvers = () => {
            throw new Error('mutated withResolvers');
        };

        const { setTimeout, setImmediate } = await import('timers/promises');

        equal(await setTimeout(1, 'timer'), 'timer');
        equal(await setImmediate('immediate'), 'immediate');
    "#)
    .await;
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
        .run(&mut runtime, "equal(globalThis.runs, 2);")
        .await
        .unwrap();
}

#[tokio::test]
async fn user_eval_cannot_inherit_builtin_trust() {
    run(r#"
        let denied = false;
        const fromEval = eval("import('tuki:core/ops');\n//# sourceURL=node:fs");

        denied = false;

        try {
            await fromEval;
        } catch {
            denied = true;
        }

        assert(denied);
    "#)
    .await;
}

// Windows does not allow colons in file names.
#[cfg(unix)]
#[tokio::test]
async fn user_files_cannot_inherit_builtin_trust() {
    let fixture = Fixture::new();
    fixture.write("node:fs", "export default import('tuki:core/ops');");
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                let denied = false;

                try {
                    await (
                        await import('./node:fs')
                    ).default;
                } catch {
                    denied = true;
                }

                assert(denied);
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn syntax_and_imported_evaluation_errors_are_preserved() {
    let fixture = Fixture::new();
    fixture.write("broken.js", "throw new Error('dependency failure');");
    let result = fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
        .run(&mut tuki_runtime::builder().build().unwrap(), "const = ;")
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

#[tokio::test]
async fn interval_cancellation_from_a_microtask_precedes_next_tick() {
    run(r#"
        let ticks = 0;

        await new Promise((resolve) => {
            const id = setInterval(() => {
                ticks++;
                queueMicrotask(() => {
                    clearTimeout(id);
                    resolve();
                });
            }, 1);
        });
        await new Promise((resolve) => setTimeout(resolve, 10));

        equal(ticks, 1);
    "#)
    .await;
}

// Creating symlinks on Windows requires developer mode or elevated privileges.
#[cfg(unix)]
#[tokio::test]
async fn symlinked_modules_share_canonical_identity() {
    let fixture = Fixture::new();
    let source = fixture.write("original.js", "export const value = {}; ");
    std::os::unix::fs::symlink(source, fixture.path("alias.js")).unwrap();
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                import * as original from './original.js';
                import * as alias from './alias.js';

                equal(original, alias);
                equal(original, await import('./alias.js'));
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn caught_dynamic_module_evaluation_errors_do_not_report_false_rejections() {
    let fixture = Fixture::new();
    fixture.write(
        "reject.js",
        "await Promise.reject(new Error('module rejection'));",
    );
    fixture.write("throw.js", "throw new Error('module throw');");
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                for (const name of ['./reject.js', './throw.js']) {
                    let caught = false;

                    try {
                        await import(name);
                    } catch (error) {
                        caught = true;

                        assert(error.message.includes('module'));
                    }

                    assert(caught);
                }
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn the_first_remaining_rejection_is_reported() {
    let result = Fixture::new()
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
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
