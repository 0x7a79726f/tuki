#![cfg(feature = "webidl")]

//! Conformance tests for the private Web IDL conversions. Userland cannot import them, so
//! a test extension that the webidl descriptor grants access to exposes them to scripts.

use std::time::Duration;

use tuki_core::extension::Extension;
use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

mod probe {
    use tuki_core::extension;

    extension! {
        name = "webidl-probe",
        dependencies = ["webidl"],
        modules = {
            tuki {
                Private "webidl-probe/bootstrap" => js("fixtures/embedding/webidl/probe.js"),
            }
        },
        bootstrap = ["tuki:webidl-probe/bootstrap"],
    }
}

fn probe_runtime() -> Tuki {
    let webidl = Extension {
        grants: &["webidl-probe"],
        ..tuki_webidl::init()
    };

    Tuki::builder()
        .extension(webidl)
        .extension(probe::init())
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
async fn conversions_follow_the_specification() {
    execute(
        &mut probe_runtime(),
        include_str!("fixtures/embedding/webidl/conversions.mjs"),
    )
    .await;
}

#[tokio::test]
async fn interface_helpers_check_brands_construction_and_arguments() {
    execute(
        &mut probe_runtime(),
        include_str!("fixtures/embedding/webidl/interfaces.mjs"),
    )
    .await;
}

#[tokio::test]
async fn conversions_ignore_intrinsics_mutated_by_user_code() {
    execute(
        &mut probe_runtime(),
        include_str!("fixtures/embedding/webidl/mutated-intrinsics.mjs"),
    )
    .await;
}

#[test]
fn extensions_need_a_grant_to_import_webidl_modules() {
    let error = Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(probe::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("Private module access denied"), "{error}");
}

#[tokio::test]
async fn userland_cannot_import_webidl_modules() {
    let mut runtime = Tuki::builder()
        .extension(tuki_webidl::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        for (const name of ['tuki:webidl/conversions', 'tuki:webidl/interfaces']) {
            let denied = false;

            try {
                await import(name);
            } catch {
                denied = true;
            }

            assert(denied, name);
        }

        assert(!('webidl' in globalThis), 'no globals');
    "#,
    )
    .await;
}
