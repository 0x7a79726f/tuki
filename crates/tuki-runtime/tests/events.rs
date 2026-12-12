#![cfg(feature = "events")]

//! Embedding contracts of the `events` extension. Script behavior is covered by the
//! conformance tests in `tests/web/events` and the WPT subset.

use std::time::Duration;

use tuki_runtime::{Tuki, error::TukiError};

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

fn runtime() -> Tuki {
    Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_events::init())
        .build()
        .unwrap()
}

async fn execute(runtime: &mut Tuki, source: &str) -> Result<(), TukiError> {
    tokio::time::timeout(
        Duration::from_secs(5),
        runtime.execute_main(&format!("{ASSERT}\n{source}"), None),
    )
    .await
    .unwrap()
}

#[test]
fn events_require_the_webidl_extension() {
    let error = Tuki::builder()
        .extension(tuki_events::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(
        error.contains("Missing extension dependency: webidl"),
        "{error}"
    );
}

#[tokio::test]
async fn minimal_runtimes_do_not_define_the_interfaces() {
    let mut runtime = Tuki::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        for (const name of ['Event', 'CustomEvent', 'EventTarget', 'AbortController', 'AbortSignal']) {
            assert(!(name in globalThis), name);
        }
    "#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn events_need_only_their_dependencies() {
    execute(
        &mut runtime(),
        r#"
        assert(typeof setTimeout === 'undefined', 'timers are not installed');

        const controller = new AbortController();
        const target = new EventTarget();
        let calls = 0;

        target.addEventListener('test', () => calls++, { signal: controller.signal });
        target.dispatchEvent(new Event('test'));
        controller.abort();
        target.dispatchEvent(new Event('test'));
        assert(calls === 1, 'listener removal');

        const privateModules = [
            'tuki:events/ops',
            'tuki:events/interfaces',
            'tuki:events/algorithms',
        ];

        for (const specifier of privateModules) {
            let denied = false;

            try {
                await import(specifier);
            } catch {
                denied = true;
            }

            assert(denied, specifier);
        }
    "#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn timeout_signals_alone_do_not_keep_the_runtime_alive() {
    let mut runtime = runtime();
    let result = execute(
        &mut runtime,
        r#"
        await new Promise((resolve) => {
            AbortSignal.timeout(1).onabort = resolve;
        });
    "#,
    )
    .await;

    assert!(
        matches!(result, Err(TukiError::UnsettledTopLevelAwait)),
        "{result:?}"
    );
}

#[tokio::test]
async fn finished_executions_release_pending_timeout_signals() {
    let mut runtime = runtime();

    execute(
        &mut runtime,
        r#"
        globalThis.signal = AbortSignal.timeout(1);
        globalThis.signal.onabort = () => {
            throw new Error('A cancelled timeout fired');
        };
    "#,
    )
    .await
    .unwrap();

    tokio::time::sleep(Duration::from_millis(20)).await;

    execute(&mut runtime, "assert(!globalThis.signal.aborted);")
        .await
        .unwrap();
    drop(runtime);
}

#[tokio::test]
async fn runtimes_keep_independent_listeners_and_signals() {
    let mut first = runtime();
    let mut second = runtime();
    let source = r#"
        globalThis.count = (globalThis.count ?? 0) + 1;
        assert(globalThis.count === 1, 'shared global object');

        globalThis.controller = new AbortController();
        globalThis.target = new EventTarget();
        target.addEventListener('test', () => globalThis.count++);
        target.dispatchEvent(new Event('test'));
        assert(globalThis.count === 2, 'listener');
    "#;

    execute(&mut first, source).await.unwrap();
    execute(&mut second, source).await.unwrap();

    execute(&mut first, "controller.abort();").await.unwrap();
    execute(
        &mut second,
        r#"
        assert(!controller.signal.aborted, 'shared signal');
        assert(globalThis.count === 2, 'shared listener');
    "#,
    )
    .await
    .unwrap();
}
