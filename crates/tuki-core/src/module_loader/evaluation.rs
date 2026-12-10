//! ESM evaluation roots and synchronous evaluation for `require()`.
//!
//! QuickJS does not expose module evaluation status. Linking a module whose dependency
//! is still evaluating aborts inside the engine, and evaluating a graph with top-level
//! await runs side effects before returning a pending promise. Every ESM evaluation in
//! Tuki starts from an explicit root: an entrypoint, a bootstrap module, a dynamic
//! import, or a synchronous `require()`. Each root records the modules its loader
//! declared. A module declared by a root that is still evaluating may itself be
//! evaluating, so synchronous loading treats it as part of a cycle.

use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    ffi::CString,
    ptr::NonNull,
    rc::Rc,
};

use rquickjs::{
    Ctx, Error, Exception, Module, Object, Persistent, Promise, Result, Value,
    promise::PromiseState, qjs,
};

use super::{
    resolver::{ModuleResolution, ResolutionError, ResolveMode},
    syntax::ModuleFacts,
};

/// Probe modules declared by the runtime itself may import private core modules.
pub(crate) const INTERNAL_PROBE_PREFIX: &str = "tuki:core/internal-probe/";
const PROBE_PREFIX: &str = "tuki:core/require-probe/";

#[derive(Default)]
pub(crate) struct Evaluation {
    /// Modules declared by each root that has not finished synchronous evaluation.
    active: RefCell<Vec<HashSet<String>>>,
    /// Roots whose evaluation promise was pending when synchronous evaluation finished.
    pending: RefCell<Vec<(Persistent<Promise<'static>>, HashSet<String>)>>,
    /// Modules from roots that failed before evaluation. They may still be unlinked.
    unevaluated: RefCell<HashSet<String>>,
    facts: RefCell<HashMap<String, Option<Rc<ModuleFacts>>>>,
    /// Results of settled synchronous evaluations, keyed by identity and facade use.
    /// Each probe stays in the QuickJS module list, so a repeated `require()` after
    /// `require.cache` deletion or an earlier failure must not declare another one.
    settled: RefCell<HashMap<(String, bool), Settled>>,
    next_probe: Cell<u64>,
}

enum Settled {
    Namespace(Persistent<Object<'static>>),
    Failed(Persistent<Value<'static>>),
    /// The graph contains top-level await. Source facts do not change, so this holds
    /// for every later synchronous load. Cycle errors are transient and are not kept.
    Async(String),
}

pub(crate) enum RootOutcome<'a, 'js> {
    /// Loading or linking failed. Declared modules may remain unlinked.
    Failed,
    Evaluated(&'a Promise<'js>),
}

pub(crate) enum GraphError {
    Cycle(String),
    Async(String),
}

impl Evaluation {
    pub fn record_load(&self, identity: &str) {
        match self.active.borrow_mut().last_mut() {
            Some(root) => {
                root.insert(identity.to_owned());
            }
            None => {
                self.unevaluated.borrow_mut().insert(identity.to_owned());
            }
        }
    }

    pub fn begin(&self) {
        self.active.borrow_mut().push(HashSet::new());
    }

    pub fn end(&self, outcome: RootOutcome<'_, '_>) {
        let Some(modules) = self.active.borrow_mut().pop() else {
            return;
        };

        match outcome {
            RootOutcome::Failed => self.unevaluated.borrow_mut().extend(modules),
            RootOutcome::Evaluated(promise) => {
                if promise.state() == PromiseState::Pending && !modules.is_empty() {
                    let promise = Persistent::save(promise.ctx(), promise.clone());

                    self.pending.borrow_mut().push((promise, modules));
                }
            }
        }
    }

    pub fn release(&self) {
        self.pending.borrow_mut().clear();
        self.settled.borrow_mut().clear();
    }

    /// Return a settled result without declaring another probe module.
    fn settled<'js>(
        &self,
        ctx: &Ctx<'js>,
        key: &(String, bool),
        parent: &str,
    ) -> Option<Result<Object<'js>>> {
        let settled = match self.settled.borrow().get(key)? {
            Settled::Namespace(namespace) => Settled::Namespace(namespace.clone()),
            Settled::Failed(error) => Settled::Failed(error.clone()),
            Settled::Async(module) => Settled::Async(module.clone()),
        };

        // The borrow is released before restoring or throwing values.
        Some(match settled {
            Settled::Namespace(namespace) => namespace.restore(ctx),
            Settled::Failed(error) => error.restore(ctx).and_then(|error| Err(ctx.throw(error))),
            Settled::Async(module) => {
                Err(graph_error(ctx, GraphError::Async(module), &key.0, parent))
            }
        })
    }

    fn settle(&self, key: (String, bool), settled: Settled) {
        self.settled.borrow_mut().insert(key, settled);
    }

    fn next_probe(&self, prefix: &str) -> String {
        let id = self.next_probe.get();

        self.next_probe.set(id.wrapping_add(1));

        format!("{prefix}{id}")
    }

    fn prune(&self, ctx: &Ctx<'_>) {
        // Restoring clones the handle. Settled roots no longer contain async modules.
        self.pending.borrow_mut().retain(|(promise, _)| {
            promise
                .clone()
                .restore(ctx)
                .is_ok_and(|promise| promise.state() == PromiseState::Pending)
        });
    }

    /// Walk a freshly loaded graph before linking it for synchronous evaluation.
    fn check_graph(
        &self,
        ctx: &Ctx<'_>,
        resolution: &ModuleResolution,
        root: &str,
    ) -> std::result::Result<Vec<String>, GraphError> {
        self.prune(ctx);

        let active = self.active.borrow();
        let Some((current, outer)) = active.split_last() else {
            return Ok(Vec::new());
        };
        let pending = self.pending.borrow();
        let mut visited = HashSet::new();
        let mut stack = vec![root.to_owned()];
        let mut walked = Vec::new();

        while let Some(identity) = stack.pop() {
            if !visited.insert(identity.clone()) || !identity.starts_with("file:") {
                continue;
            }

            if outer.iter().any(|root| root.contains(&identity)) {
                return Err(GraphError::Cycle(identity));
            }

            let unevaluated = self.unevaluated.borrow().contains(&identity);

            // A module left unlinked by a failed root can be picked up by any root.
            if unevaluated && !outer.is_empty() {
                return Err(GraphError::Cycle(identity));
            }

            let walk = unevaluated
                || current.contains(&identity)
                || pending
                    .iter()
                    .any(|(_, modules)| modules.contains(&identity));

            if !walk {
                continue;
            }

            let Some(facts) = self.facts(resolution, &identity) else {
                continue;
            };

            if facts.top_level_await {
                return Err(GraphError::Async(identity));
            }

            for request in &facts.requests {
                if let Ok(dependency) =
                    resolution.resolve(&identity, request, ResolveMode::Import, false)
                {
                    stack.push(dependency);
                }
            }

            walked.push(identity);
        }

        Ok(walked)
    }

    fn facts(&self, resolution: &ModuleResolution, identity: &str) -> Option<Rc<ModuleFacts>> {
        if let Some(facts) = self.facts.borrow().get(identity) {
            return facts.clone();
        }

        let facts = super::source::module_facts(resolution, identity).map(Rc::new);

        self.facts
            .borrow_mut()
            .insert(identity.to_owned(), facts.clone());

        facts
    }
}

fn graph_error(ctx: &Ctx<'_>, error: GraphError, root: &str, parent: &str) -> Error {
    let (code, message) = match error {
        GraphError::Cycle(module) if module == root => (
            "ERR_REQUIRE_CYCLE_MODULE",
            format!("Cannot require() ES Module {root} in a cycle. (from {parent})"),
        ),
        GraphError::Cycle(module) => (
            "ERR_REQUIRE_CYCLE_MODULE",
            format!(
                "Cannot require() ES Module {root} because its dependency {module} \
                 may still be evaluating. (from {parent})"
            ),
        ),
        GraphError::Async(module) => (
            "ERR_REQUIRE_ASYNC_MODULE",
            format!(
                "require() cannot be used on an ESM graph with top-level await. \
                 Use import() instead.\n  From {parent}\n  Requiring {root}\n  \
                 Top-level await in {module}"
            ),
        ),
    };

    ResolutionError::new(code, message).throw_plain(ctx)
}

/// Load, check, link, and synchronously evaluate an ES module graph.
///
/// The namespace is returned from a probe module that re-exports the target. Probes
/// stay in the QuickJS module list because modules cannot be unloaded.
pub(crate) fn evaluate_sync<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    parent: Option<&str>,
    facade: bool,
) -> Result<Object<'js>> {
    let resolution = ModuleResolution::state(ctx)?;
    let internal = parent.is_none();
    let parent = parent.unwrap_or_default();
    let prefix = if internal {
        INTERNAL_PROBE_PREFIX
    } else {
        PROBE_PREFIX
    };
    let target = json_string(identity);
    let source = if facade {
        format!(
            "export * from {target};\nexport {{ default }} from {target};\n\
             export const __esModule = true;\n"
        )
    } else {
        format!("export * as namespace from {target};\n")
    };
    let evaluation = &resolution.evaluation;
    let key = (identity.to_owned(), facade);

    if let Some(result) = evaluation.settled(ctx, &key, parent) {
        return result;
    }

    evaluation.begin();

    // Declaring the probe loads and resolves the target graph without linking it.
    let probe = match Module::declare(ctx.clone(), evaluation.next_probe(prefix), source) {
        Ok(probe) => probe,
        Err(error) => {
            evaluation.end(RootOutcome::Failed);

            return Err(error);
        }
    };

    if !internal {
        match evaluation.check_graph(ctx, &resolution, identity) {
            Ok(walked) => {
                let mut unevaluated = evaluation.unevaluated.borrow_mut();

                for module in walked {
                    unevaluated.remove(&module);
                }
            }
            Err(error) => {
                evaluation.end(RootOutcome::Failed);

                if let GraphError::Async(module) = &error {
                    evaluation.settle(key, Settled::Async(module.clone()));
                }

                return Err(graph_error(ctx, error, identity, parent));
            }
        }
    }

    let (evaluated, promise) = match probe.eval() {
        Ok(result) => result,
        Err(error) => {
            evaluation.end(RootOutcome::Failed);

            return Err(error);
        }
    };

    evaluation.end(RootOutcome::Evaluated(&promise));

    match promise.state() {
        PromiseState::Resolved => {
            let namespace = evaluated.namespace()?;
            let namespace: Object = if facade {
                namespace
            } else {
                namespace.get("namespace")?
            };

            evaluation.settle(
                key,
                Settled::Namespace(Persistent::save(ctx, namespace.clone())),
            );

            Ok(namespace)
        }
        // Node rethrows the original evaluation error on every later require().
        PromiseState::Rejected => match promise.result::<Value>() {
            Some(Err(Error::Exception)) => {
                let error = ctx.catch();

                evaluation.settle(key, Settled::Failed(Persistent::save(ctx, error.clone())));

                Err(ctx.throw(error))
            }
            Some(Err(error)) => Err(error),
            _ => Err(Exception::throw_message(ctx, "Module evaluation failed")),
        },
        // A dependency loaded elsewhere is still waiting on top-level await.
        PromiseState::Pending => {
            evaluation.settle(key, Settled::Async(identity.to_owned()));

            Err(graph_error(
                ctx,
                GraphError::Async(identity.to_owned()),
                identity,
                parent,
            ))
        }
    }
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

/// Evaluate an entrypoint or bootstrap module through the engine's module cache.
pub(crate) fn import_module<'js>(
    ctx: &Ctx<'js>,
    base: &str,
    identity: &str,
) -> Result<Promise<'js>> {
    use rquickjs::FromJs;

    let base = CString::new(base)?;
    let name = CString::new(identity)?;
    let resolution = ModuleResolution::state(ctx)?;

    resolution.evaluation.begin();

    // Module::import derives its referrer from a JS stack frame, which host entry
    // execution does not have. Use an explicit, validated referrer and the engine cache.
    // SAFETY: This runs outside module-loader callbacks on the owning context. Both
    // C strings live through the call, and JS_LoadModule returns an owned value.
    let raw = unsafe {
        qjs::JS_LoadModule(
            ctx.as_raw().as_ptr(),
            base.as_ptr(),
            name.as_ptr(),
            qjs::JS_UNDEFINED,
        )
    };
    // SAFETY: The returned value belongs to this context and is consumed exactly once.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        resolution.evaluation.end(RootOutcome::Failed);

        return Err(Error::Exception);
    }

    let promise = Promise::from_js(ctx, value)?;

    resolution.evaluation.end(load_outcome(&promise));

    Ok(promise)
}

/// JS_LoadModule rejects synchronously only when loading or linking fails.
/// Evaluation settles its promise through a later job.
fn load_outcome<'a, 'js>(promise: &'a Promise<'js>) -> RootOutcome<'a, 'js> {
    if promise.state() == PromiseState::Rejected {
        RootOutcome::Failed
    } else {
        RootOutcome::Evaluated(promise)
    }
}

/// Dynamic imports run as QuickJS jobs. This hook gives them an explicit root while
/// keeping QuickJS responsible for loading, linking, evaluation, and caching.
///
/// # Safety
///
/// QuickJS calls this with a live context, NUL-terminated names, an owned token, and
/// borrowed attributes. The token must be passed to `JS_FinishDynamicImport` exactly once.
pub(crate) unsafe extern "C" fn dynamic_import(
    context: *mut qjs::JSContext,
    basename: *const std::ffi::c_char,
    filename: *const std::ffi::c_char,
    token: qjs::JSValue,
    attributes: qjs::JSValue,
    _: *mut std::ffi::c_void,
) {
    let Some(pointer) = NonNull::new(context) else {
        return;
    };
    // SAFETY: QuickJS passes the context running the dynamic import job.
    let ctx = unsafe { Ctx::from_raw(pointer) };
    let resolution = ModuleResolution::state(&ctx).ok();

    if let Some(resolution) = &resolution {
        resolution.evaluation.begin();
    }

    // SAFETY: Names and attributes stay valid for the duration of this callback.
    let promise = unsafe { qjs::JS_LoadModule(context, basename, filename, attributes) };
    // SAFETY: The tag check reads the value without taking ownership.
    let failed = unsafe { qjs::JS_IsException(promise) };
    let exception = if failed {
        // SAFETY: A pending exception exists because JS_LoadModule returned one.
        unsafe { qjs::JS_GetException(context) }
    } else {
        qjs::JS_UNDEFINED
    };

    if let Some(resolution) = &resolution {
        if failed {
            resolution.evaluation.end(RootOutcome::Failed);
        } else {
            // SAFETY: The duplicate is owned by this Value and released when it drops.
            let value = unsafe { Value::from_raw(ctx.clone(), qjs::JS_DupValue(context, promise)) };

            match value.into_promise() {
                Some(promise) => resolution.evaluation.end(load_outcome(&promise)),
                None => resolution.evaluation.end(RootOutcome::Failed),
            }
        }
    }

    // SAFETY: Ownership of the token, promise, and exception passes to QuickJS.
    unsafe {
        qjs::JS_FinishDynamicImport(context, token, promise, exception);
    }
}

pub(crate) fn install_dynamic_import(ctx: &Ctx<'_>) {
    // SAFETY: The runtime outlives every context, and the hook has no opaque state.
    unsafe {
        let runtime = qjs::JS_GetRuntime(ctx.as_raw().as_ptr());

        qjs::JS_SetDynamicImportFunc(runtime, Some(dynamic_import), std::ptr::null_mut());
    }
}
