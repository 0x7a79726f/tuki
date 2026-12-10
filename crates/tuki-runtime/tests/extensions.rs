use std::{
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use tuki_core::{
    extension,
    extension::Extension,
    rquickjs::{self, Ctx},
    state::with_state,
};
use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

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
async fn minimal_runtime_has_intrinsics_and_microtasks_without_standard_apis() {
    let mut runtime = Tuki::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        for (const name of ['console', 'setTimeout', 'TextEncoder', 'Buffer']) {
            assert(!(name in globalThis), name);
        }

        await new Promise((resolve) => queueMicrotask(resolve));

        for (const name of ['node:fs', 'fs', 'node:buffer', 'tuki:fs/ops', 'tuki:core/ops']) {
            let denied = false;

            try {
                await import(name);
            } catch {
                denied = true;
            }

            assert(denied, name);
        }
    "#,
    )
    .await;
}

#[cfg(feature = "timers")]
#[tokio::test]
async fn independent_extension_selection_and_instance_registries() {
    let mut timers = Tuki::builder()
        .extension(tuki_timers::init())
        .build()
        .unwrap();
    let mut minimal = Tuki::builder().build().unwrap();

    execute(
        &mut timers,
        r#"
        assert(typeof setImmediate === 'function');
        assert(!('TextEncoder' in globalThis));
        assert(!('console' in globalThis));

        const { setImmediate: immediate } = await import('timers/promises');

        assert(await immediate(42) === 42);
    "#,
    )
    .await;
    execute(&mut minimal, "assert(!('setImmediate' in globalThis));").await;
}

#[cfg(feature = "standard")]
#[tokio::test]
async fn standard_builder_retains_default_apis() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        assert(typeof console.log === 'function');
        assert(typeof TextEncoder === 'function');
        assert(typeof setTimeout === 'function');

        const { Buffer } = await import('buffer');
        const fs = await import('node:fs');

        assert(Buffer.from('standard').toString() === 'standard');
        assert(typeof fs.readFile === 'function');
    "#,
    )
    .await;
}

#[test]
fn registration_validates_names_dependencies_cycles_bootstrap_and_reserved_modules() {
    let cases = [
        (
            vec![Extension::new("duplicate"), Extension::new("duplicate")],
            "Duplicate extension",
        ),
        (
            vec![Extension {
                dependencies: &["absent"],
                ..Extension::new("dependent")
            }],
            "Missing extension",
        ),
        (
            vec![
                Extension {
                    dependencies: &["b"],
                    ..Extension::new("a")
                },
                Extension {
                    dependencies: &["a"],
                    ..Extension::new("b")
                },
            ],
            "Circular extension",
        ),
        (vec![Extension::new("core")], "reserved extension"),
        (
            vec![Extension {
                bootstrap: &["tuki:unknown/main"],
                ..Extension::new("unknown")
            }],
            "Invalid bootstrap",
        ),
    ];

    for (extensions, expected) in cases {
        let mut builder = Tuki::builder();

        for extension in extensions {
            builder = builder.extension(extension);
        }

        let error = builder.build().err().unwrap().to_string();

        assert!(error.contains(expected), "{error}");
    }
}

fn first(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    with_state(ctx, |state| {
        state.insert(vec!["first"])?;

        Ok(())
    })
}

fn second(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    with_state(ctx, |state| {
        state.get_mut::<Vec<&str>>()?.push("second");

        Ok(())
    })
}

fn last(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    let order = with_state(ctx, |state| Ok(state.get::<Vec<&str>>()?.join(",")))?;

    ctx.globals().set("initializationOrder", order)
}

#[tokio::test]
async fn state_initialization_follows_dependencies_and_deterministic_order() {
    let dependent = Extension {
        dependencies: &["first"],
        initialize: Some(second),
        ..Extension::new("second")
    };
    let mut runtime = Tuki::builder()
        .extension(Extension {
            initialize: Some(last),
            dependencies: &["second"],
            ..Extension::new("last")
        })
        .extension(dependent)
        .extension(Extension {
            initialize: Some(first),
            ..Extension::new("first")
        })
        .build()
        .unwrap();

    execute(
        &mut runtime,
        "assert(initializationOrder === 'first,second');",
    )
    .await;
}

mod consumer {
    use super::*;

    extension! {
        name = "consumer",
        dependencies = ["probe"],
        modules = { tuki { Private "consumer/bootstrap" => js("fixtures/consumer.js") } },
        bootstrap = ["tuki:consumer/bootstrap"],
    }
}

mod denied {
    use super::*;

    extension! {
        name = "denied",
        dependencies = ["probe"],
        modules = { tuki { Private "denied/bootstrap" => js("fixtures/consumer.js") } },
        bootstrap = ["tuki:denied/bootstrap"],
    }
}

#[tokio::test]
async fn external_ops_state_lazy_modules_bootstrap_order_and_granted_access() {
    let mut runtime = Tuki::builder()
        .extension(consumer::init())
        .extension(tuki_test_extension::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        assert(probeBoot === 42);
        assert(consumerSecret === 42);
        assert(!('probeLoads' in globalThis));

        const probe = await import('probe');

        assert(probe === await import('probe:api'));
        assert(probeLoads === 1);
        assert(probe.answer === 42);
        assert(probe.double(21) === 42);
        assert(await probe.later(41) === 42);
        assert(probe.increment() === 1);
        assert(probe.increment() === 2);
        probe.remember(() => 42);

        let rejected = false;

        try {
            await probe.fail();
        } catch (error) {
            rejected = error.message.includes('fixture native rejection');
        }

        assert(rejected);

        for (const name of ['tuki:probe/ops', 'probe-private', 'tuki:probe/private']) {
            let denied = false;

            try {
                await import(name);
            } catch {
                denied = true;
            }

            assert(denied, name);
        }

        let missing = false;

        try {
            probe.missingState();
        } catch (error) {
            missing = error.message.includes('Required native state is absent');
        }

        assert(missing);
    "#,
    )
    .await;

    let error = Tuki::builder()
        .extension(denied::init())
        .extension(tuki_test_extension::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("Private module access denied"), "{error}");
}

#[tokio::test]
async fn extension_state_isolated_and_retained_javascript_released_on_destruction() {
    let observer = Arc::new(AtomicUsize::new(0));
    let mut first = Tuki::builder()
        .state(tuki_test_extension::DropObserver(observer.clone()))
        .extension(tuki_test_extension::init())
        .build()
        .unwrap();
    let mut second = Tuki::builder()
        .extension(tuki_test_extension::init())
        .build()
        .unwrap();

    execute(
        &mut first,
        r#"
        const probe = await import('probe');

        assert(probe.increment() === 1);
        assert(probe.increment() === 2);
        probe.remember(() => 42);
    "#,
    )
    .await;
    execute(
        &mut second,
        r#"
        const probe = await import('probe');

        assert(probe.increment() === 1);
    "#,
    )
    .await;

    assert_eq!(observer.load(Ordering::SeqCst), 0);
    drop(first);
    assert_eq!(observer.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn extension_stacks_are_mapped_even_without_runtime_typescript() {
    let mut runtime = Tuki::builder()
        .extension(tuki_test_extension::init())
        .build()
        .unwrap();
    let error = runtime
        .execute_main(
            r#"
        const probe = await import('probe');

        probe.mappedFailure();
    "#,
            None,
        )
        .await
        .unwrap_err()
        .to_string();

    assert!(
        error.contains("tests/extension-fixture/js/mod.ts:7:15"),
        "{error}"
    );
}

#[cfg(feature = "timers")]
#[tokio::test]
async fn cancellation_termination_and_reentry_with_external_extensions() {
    let mut runtime = Tuki::builder()
        .extension(tuki_test_extension::init())
        .extension(tuki_timers::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        const probe = await import('probe');
        const cancelled = setTimeout(() => {
            throw new Error('cancelled callback');
        }, 60000);

        clearTimeout(cancelled);
        await new Promise((resolve) => {
            setImmediate(async () => {
                assert(await probe.later(41) === 42);
                queueMicrotask(resolve);
            });
        });
        probe.later(1);
    "#,
    )
    .await;
}

struct ThreadLocalValue(Rc<u32>);

fn state_access(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    with_state(ctx, |state| {
        state.insert(ThreadLocalValue(Rc::new(42)))?;
        let value = state.get::<ThreadLocalValue>()?;

        assert_eq!(*value.0, 42);
        assert!(state.get_mut::<ThreadLocalValue>().is_err());
        drop(value);
        assert!(state.remove::<ThreadLocalValue>()?.is_some());
        assert!(state.get::<ThreadLocalValue>().is_err());

        Ok(())
    })
}

#[test]
fn state_supports_non_send_values_mutation_removal_and_borrow_errors() {
    Tuki::builder()
        .extension(Extension {
            initialize: Some(state_access),
            ..Extension::new("state")
        })
        .build()
        .unwrap();
}

mod conflict_a {
    use super::*;

    extension! {
        name = "conflict-a",
        modules = { node { "collision" => js("fixtures/consumer.js") } },
    }
}

mod conflict_b {
    use super::*;

    extension! {
        name = "conflict-b",
        modules = { node { "collision" => js("fixtures/consumer.js") } },
    }
}

mod alias_a {
    use super::*;

    extension! {
        name = "alias-a",
        modules = { example { "one" => js("fixtures/consumer.js") as "collision" } },
    }
}

mod reserved {
    use super::*;

    extension! {
        name = "reserved",
        modules = { tuki { Private "core/ops" => js("fixtures/consumer.js") } },
    }
}

#[test]
fn conflicting_module_names_aliases_and_reserved_names_are_rejected() {
    for (extensions, expected) in [
        (
            vec![conflict_a::init(), conflict_b::init()],
            "Conflicting module name",
        ),
        (vec![conflict_a::init(), alias_a::init()], "module alias"),
        (vec![reserved::init()], "reserved module"),
        (
            vec![Extension {
                bootstrap: &["tuki:core/bootstrap"],
                ..Extension::new("foreign")
            }],
            "another extension",
        ),
    ] {
        let mut builder = Tuki::builder();

        for extension in extensions {
            builder = builder.extension(extension);
        }

        let error = builder.build().err().unwrap().to_string();

        assert!(error.contains(expected), "{error}");
    }
}

#[tokio::test]
async fn cached_private_aliases_reject_static_user_imports_and_impersonation() {
    for source in ["import 'probe-private';", "import 'tuki:probe/ops';"] {
        let mut runtime = Tuki::builder()
            .extension(tuki_test_extension::init())
            .build()
            .unwrap();
        let error = runtime
            .execute_main(source, None)
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains("Private module access denied"), "{error}");
    }

    let mut runtime = Tuki::builder()
        .extension(tuki_test_extension::init())
        .build()
        .unwrap();
    let error = runtime
        .execute_main("import 'probe-private';", Some("probe:api"))
        .await
        .unwrap_err()
        .to_string();

    assert!(
        error.contains("Private module access denied") || error.contains("media type"),
        "{error}"
    );
}

#[test]
fn failed_bootstrap_releases_extension_state_before_engine_destruction() {
    let observer = Arc::new(AtomicUsize::new(0));
    let result = Tuki::builder()
        .state(tuki_test_extension::DropObserver(observer.clone()))
        .extension(denied::init())
        .extension(tuki_test_extension::init())
        .build();

    assert!(result.is_err());
    assert_eq!(observer.load(Ordering::SeqCst), 1);
}

#[cfg(feature = "timers")]
#[tokio::test]
async fn dropped_execution_future_cancels_extension_host_work() {
    let mut runtime = Tuki::builder()
        .extension(tuki_test_extension::init())
        .extension(tuki_timers::init())
        .build()
        .unwrap();
    let result = tokio::time::timeout(
        Duration::from_millis(20),
        runtime.execute_main(
            r#"
        setInterval(() => {
            throw new Error('orphan interval');
        }, 60000);
        await new Promise(() => {});
    "#,
            None,
        ),
    )
    .await;

    assert!(result.is_err());

    execute(
        &mut runtime,
        r#"
        const probe = await import('probe');

        assert(await probe.later(41) === 42);
    "#,
    )
    .await;
}

#[test]
fn private_grants_also_require_a_declared_dependency() {
    let consumer = Extension {
        dependencies: &[],
        ..consumer::init()
    };
    let error = Tuki::builder()
        .extension(consumer)
        .extension(tuki_test_extension::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("Private module access denied"), "{error}");
}

#[cfg(all(feature = "encoding", not(feature = "node")))]
#[tokio::test]
async fn encoding_cargo_feature_does_not_install_node_or_filesystem() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        assert(new TextEncoder().encode('A')[0] === 65);
        assert(!('console' in globalThis));
        assert(!('setTimeout' in globalThis));

        let unavailable = false;

        try {
            await import('node:buffer');
        } catch {
            unavailable = true;
        }

        assert(unavailable);
    "#,
    )
    .await;
}

struct RetainedState {
    _callback: tuki_core::rquickjs::Persistent<tuki_core::rquickjs::Function<'static>>,
    observer: Arc<AtomicUsize>,
}

impl Drop for RetainedState {
    fn drop(&mut self) {
        self.observer.fetch_add(1, Ordering::SeqCst);
    }
}

fn failing_initializer(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    use tuki_core::rquickjs::{Exception, Function, Persistent};

    let callback = Persistent::save(ctx, Function::new(ctx.clone(), || 42)?);

    with_state(ctx, |state| {
        let observer = state.get::<tuki_test_extension::DropObserver>()?.0.clone();

        state.insert(RetainedState {
            _callback: callback,
            observer,
        })?;

        Ok(())
    })?;

    Err(Exception::throw_message(ctx, "initializer failure"))
}

#[test]
fn initializer_errors_release_retained_javascript_state() {
    let observer = Arc::new(AtomicUsize::new(0));
    let result = Tuki::builder()
        .state(tuki_test_extension::DropObserver(observer.clone()))
        .extension(Extension {
            initialize: Some(failing_initializer),
            ..Extension::new("failing")
        })
        .build();

    assert!(
        result
            .err()
            .unwrap()
            .to_string()
            .contains("initializer failure")
    );
    assert_eq!(observer.load(Ordering::SeqCst), 1);
}

#[test]
fn filesystem_paths_cannot_be_registered_as_trusted_module_identities() {
    use tuki_core::module_loader::registry::{Access, BuiltinModule};
    use tuki_core::rquickjs::{Module, module::Declared};

    fn declare<'js>(ctx: &Ctx<'js>, name: &str) -> rquickjs::Result<Module<'js, Declared>> {
        Module::declare(ctx.clone(), name, "export {};")
    }

    const fn descriptor(name: &'static str) -> BuiltinModule {
        BuiltinModule::new(name, None, Access::Private, declare)
    }

    static MODULES: [BuiltinModule; 7] = [
        descriptor("C:/trusted.js"),
        descriptor("C:\\trusted.js"),
        descriptor("C:trusted.js"),
        descriptor("/trusted.js"),
        descriptor("/trusted:module.js"),
        descriptor("node:"),
        descriptor(":module"),
    ];

    for module in &MODULES {
        let error = Tuki::builder()
            .extension(Extension {
                modules: std::slice::from_ref(module),
                ..Extension::new("paths")
            })
            .build()
            .err()
            .unwrap()
            .to_string();

        assert!(error.contains("Invalid or reserved module name"), "{error}");
    }
}

mod early_bootstrap {
    use super::*;

    extension! {
        name = "early",
        modules = { tuki { Private "early/bootstrap" => js("fixtures/early-bootstrap.js") } },
        bootstrap = ["tuki:early/bootstrap"],
    }
}

mod later_bootstrap {
    use super::*;

    extension! {
        name = "later",
        modules = { later { "boot" => js("fixtures/later-bootstrap.js") } },
        bootstrap = ["later:boot", "later:boot"],
    }
}

#[tokio::test]
async fn bootstraps_reuse_modules_already_imported_during_initialization() {
    let mut runtime = Tuki::builder()
        .extension(later_bootstrap::init())
        .extension(early_bootstrap::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        assert(bootstrapLoads === 1, `Bootstrap ran ${bootstrapLoads} times`);
        assert(earlyNamespace === await import('later:boot'));
    "#,
    )
    .await;
}
