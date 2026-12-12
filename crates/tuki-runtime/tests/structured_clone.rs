#![cfg(feature = "structured-clone")]

//! Embedding contracts of `structuredClone()` and the core serialization it uses. Script
//! behavior is covered by the conformance tests in `tests/web/structured-clone`.

use std::time::Duration;

use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

mod probe {
    use tuki_core::{
        extension, op,
        structured_data::{deserialize_with_transfer, serialize_with_transfer},
        values::{Array, Ctx, Result, Value, Values},
    };

    /// Serialize without a transfer list, deserialize, and serialize the copy again.
    #[op]
    fn clone_twice<'js>(ctx: Ctx<'js>, value: Value<'js>) -> Result<Value<'js>> {
        let transfer = Values::new(ctx);
        let first = deserialize_with_transfer(serialize_with_transfer(&value, &transfer)?)?;
        let second = deserialize_with_transfer(serialize_with_transfer(&first, &transfer)?)?;
        let pair = Values::new(ctx);

        pair.push(first)?;
        pair.push(second)?;

        Ok(Array::from_values(ctx, &pair)?.as_value())
    }

    extension! {
        name = "structured-clone-probe",
        ops = [clone_twice],
        modules = {
            tuki {
                Private "structured-clone-probe/bootstrap" =>
                    js("fixtures/embedding/structured-clone/probe.js"),
            }
        },
        bootstrap = ["tuki:structured-clone-probe/bootstrap"],
    }
}

fn runtime() -> Tuki {
    Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_structured_clone::init())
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

#[test]
fn structured_clone_requires_the_webidl_extension() {
    let error = Tuki::builder()
        .extension(tuki_structured_clone::init())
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
async fn minimal_runtimes_do_not_define_structured_clone() {
    let mut runtime = Tuki::builder().build().unwrap();

    execute(
        &mut runtime,
        "assert(typeof structuredClone === 'undefined'); assert(typeof DOMException === 'function');",
    )
    .await;
}

#[tokio::test]
async fn structured_clone_needs_only_its_dependencies() {
    execute(
        &mut runtime(),
        r#"
        assert(!('Buffer' in globalThis) && !('process' in globalThis), 'node globals');

        const buffer = new Uint8Array([1, 2]).buffer;
        const copy = structuredClone({ buffer }, { transfer: [buffer] });

        assert(buffer.detached && copy.buffer.byteLength === 2, 'transfer');

        let name;

        try {
            structuredClone(Symbol());
        } catch (error) {
            name = error instanceof DOMException && error.name;
        }

        assert(name === 'DataCloneError', 'DataCloneError');

        let denied = false;

        try {
            await import('tuki:structured-clone/ops');
        } catch {
            denied = true;
        }

        assert(denied, 'private operations');
    "#,
    )
    .await;
}

#[tokio::test]
async fn runtimes_create_errors_and_values_in_their_own_realm() {
    let mut first = runtime();
    let mut second = runtime();
    let source = r#"
        globalThis.marker = (globalThis.marker ?? 0) + 1;
        assert(globalThis.marker === 1, 'shared global object');

        const copy = structuredClone([new Map(), new DOMException('x')]);

        assert(copy[0] instanceof Map && copy[1] instanceof DOMException, 'realm');

        try {
            structuredClone(() => {});
        } catch (error) {
            assert(error instanceof DOMException, 'error realm');
        }
    "#;

    execute(&mut first, source).await;
    execute(&mut second, source).await;
}

#[tokio::test]
async fn extensions_can_reuse_the_core_serialization() {
    let mut runtime = Tuki::builder().extension(probe::init()).build().unwrap();

    execute(
        &mut runtime,
        r#"
        const shared = { list: [1n, 'two'] };
        const input = { shared, again: shared, error: new RangeError('r', { cause: shared }) };
        const [first, second] = cloneTwice(input);

        for (const copy of [first, second]) {
            assert(copy !== input && copy.shared === copy.again, 'references');
            assert(copy.error instanceof RangeError && copy.error.cause === copy.shared, 'error');
        }

        assert(first !== second && first.shared !== second.shared, 'independent copies');

        let name;

        try {
            cloneTwice(new WeakMap());
        } catch (error) {
            name = error.name;
        }

        assert(name === 'DataCloneError', 'core errors');
    "#,
    )
    .await;
}
