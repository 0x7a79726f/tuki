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
        include_str!("fixtures/embedding/lazy/first-access-evaluates-once-and-returns-the-same-live-namespace-1.mjs"),
    )
    .await;

    assert!(runtime.builtin_declared("tuki:deferred/target"));
    assert!(!runtime.builtin_declared("tuki:deferred/failing"));
}

#[tokio::test]
async fn independent_runtimes_evaluate_their_own_modules() {
    let mut first = runtime();
    let mut second = runtime();
    let script = include_str!(
        "fixtures/embedding/lazy/independent-runtimes-evaluate-their-own-modules-1.mjs"
    );

    execute(&mut first, script).await;
    execute(&mut second, script).await;
}

#[tokio::test]
async fn cross_extension_access_requires_a_dependency_and_a_grant() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        include_str!(
            "fixtures/embedding/lazy/cross-extension-access-requires-a-dependency-and-a-grant-1.mjs"
        ),
    )
    .await;

    assert!(!runtime.builtin_declared("tuki:outsider/secret"));
}

#[tokio::test]
async fn userland_cannot_reach_the_loader_or_lazily_loaded_modules() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        include_str!("fixtures/embedding/lazy/userland-cannot-reach-the-loader-or-lazily-loaded-modules-1.mjs"),
    )
    .await;
}

#[tokio::test]
async fn top_level_await_is_rejected_before_any_side_effect() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        include_str!(
            "fixtures/embedding/lazy/top-level-await-is-rejected-before-any-side-effect-1.mjs"
        ),
    )
    .await;
}

#[tokio::test]
async fn reentrant_and_cyclic_loads_fail_without_relinking() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        include_str!(
            "fixtures/embedding/lazy/reentrant-and-cyclic-loads-fail-without-relinking-1.mjs"
        ),
    )
    .await;
}

#[tokio::test]
async fn evaluation_errors_are_rethrown_with_mapped_stacks() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        include_str!(
            "fixtures/embedding/lazy/evaluation-errors-are-rethrown-with-mapped-stacks-1.mjs"
        ),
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
        include_str!("fixtures/embedding/lazy/getters-work-while-a-user-root-that-imports-the-built-in-is-evaluating-1.mjs"),
    )
    .await;
}
