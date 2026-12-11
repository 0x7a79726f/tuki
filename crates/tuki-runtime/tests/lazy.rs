//! Synchronous lazy loading of built-in modules through `tuki:core/lazy`.

use std::time::Duration;

use tuki_runtime::Tuki;
use tuki_test_extension::{deferred, outsider};

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

fn runtime() -> Tuki {
    Tuki::builder()
        .extension(tuki_test_extension::init())
        .extension(outsider::init())
        .extension(deferred::init())
        .build()
        .unwrap()
}

async fn execute(runtime: &mut Tuki, source: &str) {
    tokio::time::timeout(
        Duration::from_secs(5),
        runtime.execute_main(&format!("{ASSERT}\n{source}"), None),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn first_access_evaluates_once_and_returns_the_same_live_namespace() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        assert(globalThis.deferredTargetEvaluations === undefined, 'evaluated before access');

        const first = api.target();
        const second = api.target();

        assert(first === second, 'namespace identity');
        assert(globalThis.deferredTargetEvaluations === 1, 'evaluation count');
        assert(Object.prototype.toString.call(first) === '[object Module]');

        assert(first.count === 0);
        assert(first.increment() === 1);
        assert(second.count === 1, 'live binding');
    "#,
    )
    .await;

    assert!(runtime.builtin_declared("tuki:deferred/target"));
    assert!(!runtime.builtin_declared("tuki:deferred/failing"));
}

#[tokio::test]
async fn independent_runtimes_evaluate_their_own_modules() {
    let mut first = runtime();
    let mut second = runtime();
    let script = r#"
        const api = await import('deferred:api');

        api.target().increment();
        api.target().increment();

        assert(globalThis.deferredTargetEvaluations === 1, 'evaluation count');
        assert(api.target().count === 2, 'per-runtime state');
    "#;

    execute(&mut first, script).await;
    execute(&mut second, script).await;
}

#[tokio::test]
async fn cross_extension_access_requires_a_dependency_and_a_grant() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        assert(api.probePrivate().secret === 42, 'granted module');

        const denied = api.request('tuki:outsider/secret');

        assert(denied.code === 'ERR_ACCESS_DENIED', String(denied.code));
        assert(denied.message.includes('tuki:outsider/secret'), denied.message);
        assert(denied.message.includes('tuki:deferred/loader'), denied.message);

        const unknown = api.request('tuki:deferred/missing');

        assert(unknown.code === 'ERR_UNKNOWN_BUILTIN_MODULE', String(unknown.code));

        const relative = api.request('./target.ts');

        assert(relative.code === 'ERR_UNKNOWN_BUILTIN_MODULE', String(relative.code));

        const invalid = api.request(42);

        assert(invalid instanceof TypeError, String(invalid));

        // Aliases resolve to their canonical identity.
        assert(api.loadAndCall('probe-private') === api.probePrivate(), 'alias identity');
    "#,
    )
    .await;

    assert!(!runtime.builtin_declared("tuki:outsider/secret"));
}

#[tokio::test]
async fn userland_cannot_reach_the_loader_or_lazily_loaded_modules() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        api.target();

        async function importCode(specifier) {
            try {
                await import(specifier);
            } catch (error) {
                return error.code;
            }

            return 'loaded';
        }

        const cases = [
            ['tuki:core/lazy', 'ERR_UNKNOWN_BUILTIN_MODULE'],
            ['tuki:core/lazy|tuki:deferred/loader', 'ERR_UNKNOWN_BUILTIN_MODULE'],
            ['tuki:core/lazy|file:///spoof.js', 'ERR_UNKNOWN_BUILTIN_MODULE'],
            ['tuki:deferred/loader', 'ERR_ACCESS_DENIED'],
            // The target is cached in QuickJS, and access control still applies.
            ['tuki:deferred/target', 'ERR_ACCESS_DENIED'],
            // Public built-ins cannot import the loader.
            ['deferred:exposed', 'ERR_UNKNOWN_BUILTIN_MODULE'],
        ];

        for (const [specifier, expected] of cases) {
            const code = await importCode(specifier);

            assert(code === expected, `${specifier}: ${code}`);
        }

        assert(!('load' in api), 'public module exposes no loader');
    "#,
    )
    .await;
}

#[tokio::test]
async fn top_level_await_is_rejected_before_any_side_effect() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        const first = api.asyncParent();
        const second = api.asyncParent();

        assert(first.code === 'ERR_LAZY_MODULE_ASYNC', String(first.code));
        assert(first.message.includes('tuki:deferred/async-child'), first.message);
        assert(second.code === 'ERR_LAZY_MODULE_ASYNC', String(second.code));

        assert(globalThis.deferredAsyncChild === undefined, 'child side effect');
        assert(globalThis.deferredAsyncParent === undefined, 'parent side effect');
    "#,
    )
    .await;
}

#[tokio::test]
async fn reentrant_and_cyclic_loads_fail_without_relinking() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        const reentrant = api.reentrant();

        assert(!(reentrant instanceof Error), 'reentrant module failed');
        assert(reentrant.error.code === 'ERR_LAZY_MODULE_CYCLE', String(reentrant.error));
        assert(api.reentrant() === reentrant, 'settled namespace');

        const cycle = api.cycle();

        assert(cycle.nested.code === 'ERR_LAZY_MODULE_CYCLE', String(cycle.nested));
        assert(cycle.nested.message.includes('tuki:deferred/cycle-a'), cycle.nested.message);
        assert(api.cycle() === cycle, 'settled namespace');

        // Once cycle-a has finished evaluating, cycle-c can link and evaluate.
        const late = api.loadAndCall('tuki:deferred/cycle-c');

        assert(late.value === cycle.nested, 'cycle-c value');
    "#,
    )
    .await;
}

#[tokio::test]
async fn evaluation_errors_are_rethrown_with_mapped_stacks() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        const api = await import('deferred:api');

        const first = api.failing();
        const second = api.failing();

        assert(first instanceof Error, String(first));
        assert(first.message === 'deferred failure', first.message);
        assert(first === second, 'same error');
        assert(globalThis.deferredFailingEvaluations === 1, 'evaluation count');
        assert(
            first.stack.includes('tests/extension-fixture/js/deferred/failing.ts:5:'),
            first.stack,
        );
    "#,
    )
    .await;
}

#[tokio::test]
async fn runtimes_with_lazily_loaded_modules_are_destroyed_cleanly() {
    for _ in 0..3 {
        let mut runtime = runtime();

        execute(
            &mut runtime,
            r#"
            const api = await import('deferred:api');

            api.target();
            api.failing();
            api.asyncParent();
            api.reentrant();
        "#,
        )
        .await;

        drop(runtime);
    }
}

#[tokio::test]
async fn getters_work_while_a_user_root_that_imports_the_built_in_is_evaluating() {
    let mut runtime = runtime();

    // The entry root declares `deferred:api` and its loader and is still evaluating when
    // the getter runs. Those built-ins have already finished evaluating.
    execute(
        &mut runtime,
        r#"
        import * as api from 'deferred:api';

        assert(api.target().increment() === 1, 'static import');

        await null;

        assert(api.target().increment() === 2, 'after await');
    "#,
    )
    .await;
}
