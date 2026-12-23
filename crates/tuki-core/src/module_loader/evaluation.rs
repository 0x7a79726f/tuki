//! Module graph evaluation for entrypoints, bootstrap modules, synchronous `require()`
//! of ES modules, and lazy built-ins.
//!
//! LibJS keeps each module's evaluation status, so synchronous loading inspects the
//! actual graph before linking it. A module that is linking or evaluating belongs to a
//! cycle with the caller, and a graph with unevaluated top-level await cannot finish
//! synchronously. Both are reported before linking, because linking a graph that
//! contains an evaluating module violates an engine assertion. Evaluated modules keep
//! their result: a later synchronous load returns the same namespace or rethrows the
//! same error.

use std::collections::HashSet;

use libjs_sys::libjs_rust::api::{self, ForeignCellSlot, Gc, Module, SourceCode, SourceTextModule};

use super::{loader, resolver::ResolutionError};
use crate::{
    runtime::host::{self, HostState},
    values::{Ctx, Error, Object, Promise, PromiseStatus, Result, utf16},
};

/// How a synchronous evaluation was requested.
#[derive(Clone, Copy)]
pub(crate) enum SyncLoad<'a> {
    /// A trusted core module loaded by the runtime itself, such as the CommonJS loader.
    Internal,
    /// `require()` from `parent`.
    Require { parent: &'a str },
    /// A built-in loaded on first use by an authorized built-in importer.
    Lazy { importer: &'a str },
}

enum GraphError {
    Cycle(String),
    Async(String),
}

/// The evaluation status of a source text module. LibJS's status type is not part of
/// its embedding API, so this reads the name of the variant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Unevaluated,
    Unknown,
    Linking,
    Evaluating,
    EvaluatingAsync,
    Evaluated,
}

fn status(module: Gc<Module>) -> Option<Status> {
    let cyclic = module.as_cyclic_module()?;
    let status = parse_status(&format!("{:?}", cyclic.status()));

    Some(status)
}

fn parse_status(name: &str) -> Status {
    match name {
        "New" | "Unlinked" | "Linked" => Status::Unevaluated,
        "Linking" => Status::Linking,
        "Evaluating" => Status::Evaluating,
        "EvaluatingAsync" => Status::EvaluatingAsync,
        "Evaluated" => Status::Evaluated,
        _ => Status::Unknown,
    }
}

/// Load every module of the graph rooted at `module`. The host hook finishes each load
/// synchronously, so the returned promise has settled.
fn load_graph(ctx: Ctx<'_>, module: Gc<Module>) -> Result<()> {
    let capability = module.load_requested_modules(ctx.vm(), ForeignCellSlot::empty());
    let promise = capability
        .promise()
        .downcast::<api::Promise>()
        .ok_or_else(|| Error::message("Module loading did not return a promise"))?;
    let promise = Promise::from_raw(ctx, promise);

    match promise.status() {
        PromiseStatus::Fulfilled => Ok(()),
        PromiseStatus::Rejected => {
            promise.mark_handled();

            Err(Error::throw(promise.result()))
        }
        PromiseStatus::Pending => Err(Error::message("Module loading did not finish")),
    }
}

/// Load, link, and start evaluating the graph rooted at `module`. The promise settles
/// when evaluation, including top-level await, finishes.
pub(crate) fn evaluate(ctx: Ctx<'_>, module: Gc<Module>) -> Result<Promise<'_>> {
    load_graph(ctx, module)?;
    module
        .link(ctx.vm())
        .map_err(|error| Error::from_throw(ctx, error))?;

    let capability = module
        .evaluate(ctx.vm())
        .map_err(|error| Error::from_throw(ctx, error))?;
    let promise = capability
        .promise()
        .downcast::<api::Promise>()
        .ok_or_else(|| Error::message("Module evaluation did not return a promise"))?;

    Ok(Promise::from_raw(ctx, promise))
}

/// Report a module that may still be evaluating or that awaits at top level.
fn check_graph(root: Gc<Module>) -> std::result::Result<(), GraphError> {
    let mut visited = HashSet::new();
    let mut stack = vec![root];

    while let Some(module) = stack.pop() {
        if !visited.insert(module.as_non_null()) {
            continue;
        }

        let Some(status) = status(module) else {
            continue;
        };
        let identity = || module.filename().to_owned();

        match status {
            Status::Evaluated => continue,
            Status::Unknown | Status::Linking | Status::Evaluating => {
                return Err(GraphError::Cycle(identity()));
            }
            Status::EvaluatingAsync => return Err(GraphError::Async(identity())),
            Status::Unevaluated => {}
        }

        let Some(cyclic) = module.as_cyclic_module() else {
            continue;
        };

        if cyclic.has_top_level_await() {
            return Err(GraphError::Async(identity()));
        }

        for request in cyclic.requested_modules() {
            stack.push(cyclic.get_imported_module(request));
        }
    }

    Ok(())
}

fn graph_error(error: GraphError, root: &str, load: SyncLoad<'_>) -> Error {
    let error = match load {
        SyncLoad::Lazy { importer } => match error {
            GraphError::Cycle(module) => ResolutionError::new(
                "ERR_LAZY_MODULE_CYCLE",
                format!(
                    "Cannot lazily load {root} from {importer} because {module} \
                     may still be evaluating"
                ),
            ),
            GraphError::Async(module) => ResolutionError::new(
                "ERR_LAZY_MODULE_ASYNC",
                format!(
                    "Cannot lazily load {root} from {importer} because {module} \
                     uses top-level await"
                ),
            ),
        },
        SyncLoad::Require { parent } => match error {
            GraphError::Cycle(module) if module == root => ResolutionError::new(
                "ERR_REQUIRE_CYCLE_MODULE",
                format!("Cannot require() ES Module {root} in a cycle. (from {parent})"),
            ),
            GraphError::Cycle(module) => ResolutionError::new(
                "ERR_REQUIRE_CYCLE_MODULE",
                format!(
                    "Cannot require() ES Module {root} because its dependency {module} \
                     may still be evaluating. (from {parent})"
                ),
            ),
            GraphError::Async(module) => ResolutionError::new(
                "ERR_REQUIRE_ASYNC_MODULE",
                format!(
                    "require() cannot be used on an ESM graph with top-level await. \
                     Use import() instead.\n  From {parent}\n  Requiring {root}\n  \
                     Top-level await in {module}"
                ),
            ),
        },
        SyncLoad::Internal => match error {
            GraphError::Cycle(module) | GraphError::Async(module) => ResolutionError::new(
                "ERR_INTERNAL_ASSERTION",
                format!("Cannot synchronously load {root} because of {module}"),
            ),
        },
    };

    error.into_plain_error()
}

/// Synchronously evaluate the graph of `module` and return its namespace.
fn evaluate_module_sync<'js>(
    ctx: Ctx<'js>,
    module: Gc<Module>,
    identity: &str,
    load: SyncLoad<'_>,
) -> Result<Object<'js>> {
    load_graph(ctx, module)?;
    check_graph(module).map_err(|error| graph_error(error, identity, load))?;
    module
        .link(ctx.vm())
        .map_err(|error| Error::from_throw(ctx, error))?;

    let capability = module
        .evaluate(ctx.vm())
        .map_err(|error| Error::from_throw(ctx, error))?;
    let promise = capability
        .promise()
        .downcast::<api::Promise>()
        .ok_or_else(|| Error::message("Module evaluation did not return a promise"))?;
    let promise = Promise::from_raw(ctx, promise);

    match promise.status() {
        PromiseStatus::Fulfilled => {
            let namespace = module.get_module_namespace(ctx.vm());

            Ok(Object::from_raw(ctx, namespace))
        }
        // An evaluated module rejects every later evaluation with its original error,
        // so Node's repeated require() of a failed module is preserved.
        PromiseStatus::Rejected => {
            promise.mark_handled();

            Err(Error::throw(promise.result()))
        }
        // A dependency loaded elsewhere is still waiting on top-level await.
        PromiseStatus::Pending => Err(graph_error(
            GraphError::Async(identity.to_owned()),
            identity,
            load,
        )),
    }
}

/// Load and synchronously evaluate an ES module graph, returning its namespace.
pub(crate) fn evaluate_sync<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    load: SyncLoad<'_>,
) -> Result<Object<'js>> {
    let resolution = host::resolution(ctx)?;
    let module = loader::module_for_identity(ctx, &resolution, identity)?;

    evaluate_module_sync(ctx, module, identity, load)
}

/// The namespace of `identity` for `require()`, with `__esModule: true` added through
/// a facade module when the module has a default export and no `__esModule` export.
pub(crate) fn require_namespace<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    parent: &str,
) -> Result<Object<'js>> {
    let load = SyncLoad::Require { parent };
    let namespace = evaluate_sync(ctx, identity, load)?;

    if namespace.contains_key("module.exports")?
        || !namespace.contains_key("default")?
        || namespace.contains_key("__esModule")?
    {
        return Ok(namespace);
    }

    let host = HostState::get(ctx.vm())?;
    let cached = host.facades.borrow().get(identity).copied();
    let facade = match cached {
        Some(facade) => facade,
        None => {
            let facade = declare_facade(ctx, identity)?;

            host.facades
                .borrow_mut(ctx.vm())
                .insert(identity.to_owned(), facade);
            facade
        }
    };

    evaluate_module_sync(ctx, facade, identity, load)
}

/// A module that re-exports `identity` and adds `__esModule`. It is named after its
/// target, so its import of the target resolves from the target's own identity.
fn declare_facade(ctx: Ctx<'_>, identity: &str) -> Result<Gc<Module>> {
    let target =
        serde_json::to_string(identity).map_err(|error| Error::message(error.to_string()))?;
    let source = format!(
        "export * from {target};\nexport {{ default }} from {target};\n\
         export const __esModule = true;\n"
    );
    let code = SourceCode::create(utf16(identity), utf16(&source));
    let module = SourceTextModule::parse(ctx.vm(), code, ctx.realm()?, identity)
        .map_err(|errors| parse_error(identity, &errors))?;

    Ok(module.upcast())
}

pub(crate) fn parse_error(identity: &str, errors: &[api::ParserError]) -> Error {
    let message = match errors.first() {
        Some(error) => format!(
            "{}: {} ({}:{}:{})",
            identity, error.message, identity, error.line, error.column
        ),
        None => format!("{identity}: Invalid syntax"),
    };

    Error::syntax_error(message)
}

/// Evaluate an entrypoint or bootstrap module through the module cache.
pub(crate) fn import_module<'js>(
    ctx: Ctx<'js>,
    base: &str,
    identity: &str,
) -> Result<Promise<'js>> {
    let module = loader::load_module(ctx, base, identity, &[], None)?;

    evaluate(ctx, module)
}

/// Probes for the LibJS guarantees that synchronous module loading relies on.
#[cfg(test)]
mod tests {
    use std::{ffi::c_void, ptr::NonNull};

    use libjs_sys::libjs_rust::api::{
        Gc, ImportedModulePayload, ImportedModuleReferrer, Module, ModuleRequest, SourceCode,
        SourceTextModule, Utf16View, Vm, finish_loading_imported_module,
    };

    use super::{Status, evaluate, parse_status, status};
    use crate::{
        module_loader::synthetic,
        runtime::{
            engine::Engine,
            event_loop::EventLoop,
            host::{HostState, Services},
        },
        state::State,
        values::{Ctx, Error, Function, Object, PromiseStatus, Value, utf16},
    };

    #[test]
    fn unknown_module_statuses_fail_closed() {
        for name in ["New", "Unlinked", "Linked"] {
            assert_eq!(parse_status(name), Status::Unevaluated);
        }

        for name in ["", "Unknown", "evaluated", "FutureStatus"] {
            assert_eq!(parse_status(name), Status::Unknown);
        }
    }

    fn parse(ctx: Ctx<'_>, identity: &str, source: &str) -> Gc<Module> {
        let code = SourceCode::create(utf16(identity), utf16(source));

        SourceTextModule::parse(ctx.vm(), code, ctx.realm().unwrap(), identity)
            .unwrap_or_else(|_| panic!("{identity} should parse"))
            .upcast()
    }

    /// Resolve imports to modules registered in the host state by identity.
    fn load_registered(
        vm: &Vm,
        referrer: ImportedModuleReferrer,
        request: &ModuleRequest,
        _: Option<NonNull<c_void>>,
        payload: ImportedModulePayload,
    ) {
        let specifier = Utf16View::of_fly_string(&request.module_specifier).to_utf8();
        let module = HostState::get(vm)
            .unwrap()
            .modules
            .borrow()
            .get(&specifier)
            .copied();

        finish_loading_imported_module(vm, referrer, request, payload, Ok(module.unwrap()));
    }

    fn run_script(ctx: Ctx<'_>, source: &str) {
        let module = parse(ctx, "file:///setup.mjs", source);

        evaluate(ctx, module).unwrap();
    }

    fn global<'js>(ctx: Ctx<'js>, name: &str) -> Value<'js> {
        ctx.global().unwrap().get(name).unwrap()
    }

    #[test]
    fn synchronous_module_evaluation_does_not_drain_unrelated_jobs() {
        let engine = Engine::new().unwrap();
        // Draining jobs reads native state at the end of the checkpoint.
        let state = std::rc::Rc::new(State::default());

        HostState::set_services(
            engine.vm(),
            Services {
                state: std::rc::Rc::downgrade(&state),
                ..Services::default()
            },
        )
        .unwrap();

        engine.with(|ctx| {
            run_script(
                ctx,
                "globalThis.jobs = 0; Promise.resolve().then(() => globalThis.jobs++);",
            );

            let module = parse(
                ctx,
                "file:///probe.mjs",
                r#"
                    globalThis.evaluations = (globalThis.evaluations || 0) + 1;

                    export let counter = 1;
                "#,
            );
            let promise = evaluate(ctx, module).unwrap();

            assert_eq!(promise.status(), PromiseStatus::Fulfilled);
            assert_eq!(global(ctx, "jobs").as_number(), Some(0.0));
            assert_eq!(status(module), Some(Status::Evaluated));

            // A second evaluation returns the settled result without running the body.
            let second = evaluate(ctx, module).unwrap();

            assert_eq!(second.status(), PromiseStatus::Fulfilled);
            assert_eq!(global(ctx, "evaluations").as_number(), Some(1.0));

            EventLoop::drain_jobs(ctx).unwrap();

            assert_eq!(global(ctx, "jobs").as_number(), Some(1.0));
        });
    }

    #[test]
    fn evaluating_top_level_await_runs_side_effects_before_a_pending_result() {
        let engine = Engine::new().unwrap();

        engine.with(|ctx| {
            let module = parse(
                ctx,
                "file:///async.mjs",
                "globalThis.sideEffect = true; await new Promise(() => {});",
            );
            let promise = evaluate(ctx, module).unwrap();

            assert_eq!(promise.status(), PromiseStatus::Pending);
            assert_eq!(global(ctx, "sideEffect").as_bool(), Some(true));
            assert_eq!(status(module), Some(Status::EvaluatingAsync));
        });
    }

    #[test]
    fn rejected_evaluation_keeps_the_original_exception() {
        let engine = Engine::new().unwrap();

        engine.with(|ctx| {
            run_script(ctx, "globalThis.original = { marker: true };");

            let module = parse(ctx, "file:///failed.mjs", "throw globalThis.original;");
            let promise = evaluate(ctx, module).unwrap();

            assert_eq!(promise.status(), PromiseStatus::Rejected);
            assert!(promise.result().same_value(&global(ctx, "original")));

            promise.mark_handled();

            let second = evaluate(ctx, module).unwrap();

            assert_eq!(second.status(), PromiseStatus::Rejected);
            assert!(second.result().same_value(&global(ctx, "original")));
            second.mark_handled();
        });
    }

    #[test]
    fn synthetic_modules_keep_export_values_in_every_graph() {
        let engine = Engine::new().unwrap();

        engine.vm().set_host_load_imported_module(load_registered);
        engine.with(|ctx| {
            let synthetic =
                synthetic::create(ctx, "test:synthetic", &["value"], |ctx, _, exports| {
                    exports.set("value", Object::new(ctx)?.as_value())
                })
                .unwrap();

            HostState::get(ctx.vm())
                .unwrap()
                .modules
                .borrow_mut(ctx.vm())
                .insert("test:synthetic".into(), synthetic);

            // Each importer links the synthetic module into a new graph.
            let mut values = Vec::new();

            for identity in ["file:///first.mjs", "file:///second.mjs"] {
                let importer = parse(
                    ctx,
                    identity,
                    "import { value } from 'test:synthetic'; export const seen = value;",
                );

                evaluate(ctx, importer).unwrap();

                let namespace = importer.get_module_namespace(ctx.vm());

                values.push(
                    Object::from_raw(ctx, namespace)
                        .get::<Value>("seen")
                        .unwrap()
                        .raw(),
                );
            }

            assert!(values[0].is_object());
            assert_eq!(values[0], values[1]);
        });
    }

    const ABORT_PROBE: &str = "TUKI_ENGINE_ABORT_PROBE";

    /// Link the module that is currently evaluating, as a naive `require()` of the
    /// evaluating entrypoint would. Runs only in the child process started below.
    fn link_evaluating_module() {
        let engine = Engine::new().unwrap();

        engine.with(|ctx| {
            let reenter = Function::new(ctx, "reenter", 0, |arguments| {
                let ctx = arguments.ctx();
                let module = HostState::get(ctx.vm())?
                    .modules
                    .borrow()
                    .get("file:///evaluating.mjs")
                    .copied()
                    .ok_or_else(|| crate::values::Error::message("missing module"))?;

                module
                    .link(ctx.vm())
                    .map_err(|error| Error::from_throw(ctx, error))?;

                Ok(ctx.undefined())
            })
            .unwrap();

            ctx.global().unwrap().set("reenter", reenter).unwrap();

            let module = parse(
                ctx,
                "file:///evaluating.mjs",
                "reenter(); export const value = 1;",
            );

            HostState::get(ctx.vm())
                .unwrap()
                .modules
                .borrow_mut(ctx.vm())
                .insert("file:///evaluating.mjs".into(), module);

            let _ = evaluate(ctx, module);
        });
    }

    /// LibJS asserts that a module being linked is not evaluating. The failed assertion
    /// cannot unwind through the interpreter, so it aborts the process and the probe
    /// runs in a child. Tuki's `ERR_REQUIRE_CYCLE_MODULE` check keeps production code off
    /// this path. If this test starts failing, the engine has changed and the check can
    /// be revisited.
    #[test]
    fn linking_an_evaluating_module_aborts_the_engine() {
        if std::env::var_os(ABORT_PROBE).is_some() {
            link_evaluating_module();

            return;
        }

        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "module_loader::evaluation::tests::linking_an_evaluating_module_aborts_the_engine",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(ABORT_PROBE, "1")
            .env("RUST_BACKTRACE", "0")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);

        // A test failure exits with 101. An abort ends the process without a test result.
        assert!(
            !output.status.success(),
            "the engine accepted the link: {output:?}"
        );
        assert_ne!(output.status.code(), Some(101), "{stderr}");
        assert!(stderr.contains("cyclic_module.rs"), "{stderr}");

        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;

            assert_eq!(
                output.status.signal(),
                Some(6),
                "expected SIGABRT: {stderr}"
            );
        }
    }
}
