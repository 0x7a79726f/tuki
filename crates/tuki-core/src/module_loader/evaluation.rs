//! ESM evaluation roots and synchronous evaluation for `require()` and lazy built-ins.
//!
//! QuickJS does not expose module evaluation status. Linking a module whose dependency
//! is still evaluating aborts inside the engine, and evaluating a graph with top-level
//! await runs side effects before returning a pending promise. Every ESM evaluation in
//! Tuki starts from an explicit root: an entrypoint, a bootstrap module, a dynamic
//! import, or a synchronous `require()`. Each root records the modules its loader
//! declared. A module declared by a root that is still evaluating may itself be
//! evaluating, so synchronous loading treats it as part of a cycle.
//!
//! `require()` checks only filesystem modules, because built-ins never use top-level
//! await. Lazy built-in loads also walk built-in graphs. They follow the imports the
//! resolver recorded and parse an embedded source only if it contains `await`.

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
    syntax::{Language, ModuleFacts},
};

/// Probe modules declared by the runtime itself may import private core modules.
pub(crate) const INTERNAL_PROBE_PREFIX: &str = "tuki:core/internal-probe/";
const PROBE_PREFIX: &str = "tuki:core/require-probe/";

#[derive(Default)]
pub(crate) struct Evaluation {
    /// Modules declared by each root that has not finished synchronous evaluation.
    active: RefCell<Vec<HashSet<String>>>,
    /// Built-ins declared by each active root. Only roots whose target is a built-in
    /// record them, because user code never runs while such a root is evaluating. A
    /// built-in from a user root has finished evaluating before user code can call a
    /// lazy getter, or has not started and can still be linked.
    active_builtins: RefCell<Vec<Option<HashSet<String>>>>,
    /// Roots whose evaluation promise was pending when synchronous evaluation finished.
    pending: RefCell<Vec<(Persistent<Promise<'static>>, HashSet<String>)>>,
    /// Modules from roots that failed before evaluation. They may still be unlinked.
    unevaluated: RefCell<HashSet<String>>,
    facts: RefCell<HashMap<String, Option<Rc<ModuleFacts>>>>,
    /// Embedded JavaScript of declared built-ins, parsed only for lazy loading checks.
    builtin_sources: RefCell<HashMap<String, &'static str>>,
    /// Static imports between built-ins, recorded as QuickJS resolves them. Lazy loading
    /// walks these instead of parsing built-in sources.
    builtin_imports: RefCell<HashMap<&'static str, Vec<&'static str>>>,
    /// Results of settled synchronous evaluations, keyed by identity. Each probe stays
    /// in the QuickJS module list, so a repeated `require()` after `require.cache`
    /// deletion or an earlier failure must not declare another one. Lazy built-in
    /// loads share these namespaces, which keeps repeated accesses allocation-free.
    settled: RefCell<HashMap<String, Settled>>,
    /// Settled `require()` facades that add `__esModule`, keyed by identity.
    settled_facades: RefCell<HashMap<String, Settled>>,
    next_probe: Cell<u64>,
}

/// How a synchronous evaluation was requested.
#[derive(Clone, Copy)]
pub(crate) enum SyncLoad<'a> {
    /// A trusted core module loaded by the runtime itself, such as the CommonJS loader.
    Internal,
    /// `require()` from `parent`. A facade adds `__esModule` to default-only modules.
    Require { parent: &'a str, facade: bool },
    /// A built-in loaded on first use by an authorized built-in importer.
    Lazy { importer: &'a str },
}

impl SyncLoad<'_> {
    fn parent(&self) -> &str {
        match self {
            Self::Internal => "",
            Self::Require { parent, .. } => parent,
            Self::Lazy { importer } => importer,
        }
    }

    fn facade(&self) -> bool {
        matches!(self, Self::Require { facade: true, .. })
    }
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

    pub fn record_builtin_load(&self, identity: &str) {
        if let Some(Some(root)) = self.active_builtins.borrow_mut().last_mut() {
            root.insert(identity.to_owned());
        }
    }

    /// Start a root. `builtin` is true when the root's target is a registered built-in.
    pub fn begin(&self, builtin: bool) {
        self.active.borrow_mut().push(HashSet::new());
        self.active_builtins
            .borrow_mut()
            .push(builtin.then(HashSet::new));
    }

    pub fn end(&self, outcome: RootOutcome<'_, '_>) {
        self.active_builtins.borrow_mut().pop();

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
        self.settled_facades.borrow_mut().clear();
    }

    pub fn record_builtin_source(&self, identity: &str, javascript: &'static str) {
        self.builtin_sources
            .borrow_mut()
            .insert(identity.to_owned(), javascript);
    }

    pub fn record_builtin_import(&self, importer: &'static str, target: &'static str) {
        let mut imports = self.builtin_imports.borrow_mut();
        let targets = imports.entry(importer).or_default();

        if !targets.contains(&target) {
            targets.push(target);
        }
    }

    pub fn builtin_declared(&self, identity: &str) -> bool {
        self.builtin_sources.borrow().contains_key(identity)
    }

    fn settled_map(&self, facade: bool) -> &RefCell<HashMap<String, Settled>> {
        if facade {
            &self.settled_facades
        } else {
            &self.settled
        }
    }

    /// Return a settled result without declaring another probe module.
    fn settled<'js>(
        &self,
        ctx: &Ctx<'js>,
        identity: &str,
        load: SyncLoad<'_>,
    ) -> Option<Result<Object<'js>>> {
        let settled = match self.settled_map(load.facade()).borrow().get(identity)? {
            Settled::Namespace(namespace) => Settled::Namespace(namespace.clone()),
            Settled::Failed(error) => Settled::Failed(error.clone()),
            Settled::Async(module) => Settled::Async(module.clone()),
        };

        // The borrow is released before restoring or throwing values.
        Some(match settled {
            Settled::Namespace(namespace) => namespace.restore(ctx),
            Settled::Failed(error) => error.restore(ctx).and_then(|error| Err(ctx.throw(error))),
            Settled::Async(module) => {
                Err(graph_error(ctx, GraphError::Async(module), identity, load))
            }
        })
    }

    fn settle(&self, identity: &str, load: SyncLoad<'_>, settled: Settled) {
        self.settled_map(load.facade())
            .borrow_mut()
            .insert(identity.to_owned(), settled);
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
    /// `builtins` also walks embedded built-in modules, which lazy loading requires.
    fn check_graph(
        &self,
        ctx: &Ctx<'_>,
        resolution: &ModuleResolution,
        root: &str,
        builtins: bool,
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
            if !visited.insert(identity.clone()) {
                continue;
            }

            if !identity.starts_with("file:") {
                if !builtins {
                    continue;
                }

                // Built-ins never import user modules, so this walk stays inside them.
                if self.builtin_evaluating(&identity) {
                    return Err(GraphError::Cycle(identity));
                }

                // A module declared by an earlier root may first evaluate in this one.
                if let Some(Some(root)) = self.active_builtins.borrow_mut().last_mut() {
                    root.insert(identity.clone());
                }

                if self.builtin_top_level_await(resolution, &identity) {
                    return Err(GraphError::Async(identity));
                }

                if let Some(targets) = self.builtin_imports.borrow().get(identity.as_str()) {
                    stack.extend(targets.iter().map(|target| (*target).to_owned()));
                }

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

    /// A built-in declared by an outer built-in root may still be evaluating.
    fn builtin_evaluating(&self, identity: &str) -> bool {
        let roots = self.active_builtins.borrow();
        let Some((_, outer)) = roots.split_last() else {
            return false;
        };

        outer.iter().flatten().any(|root| root.contains(identity))
    }

    /// Parsing is the main cost of a first lazy load, so only sources that contain
    /// `await` at all are parsed. Native built-ins have no source and never await.
    fn builtin_top_level_await(&self, resolution: &ModuleResolution, identity: &str) -> bool {
        let source = self.builtin_sources.borrow().get(identity).copied();

        source.is_some_and(|source| source.contains("await"))
            && self
                .facts(resolution, identity)
                .is_some_and(|facts| facts.top_level_await)
    }

    fn facts(&self, resolution: &ModuleResolution, identity: &str) -> Option<Rc<ModuleFacts>> {
        if let Some(facts) = self.facts.borrow().get(identity) {
            return facts.clone();
        }

        let builtin = self.builtin_sources.borrow().get(identity).copied();
        let facts = match builtin {
            Some(javascript) => super::syntax::module_facts(javascript, Language::JavaScript),
            None => super::source::module_facts(resolution, identity),
        }
        .map(Rc::new);

        self.facts
            .borrow_mut()
            .insert(identity.to_owned(), facts.clone());

        facts
    }
}

fn graph_error(ctx: &Ctx<'_>, error: GraphError, root: &str, load: SyncLoad<'_>) -> Error {
    let parent = load.parent();

    if let SyncLoad::Lazy { importer } = load {
        let (code, message) = match error {
            GraphError::Cycle(module) => (
                "ERR_LAZY_MODULE_CYCLE",
                format!(
                    "Cannot lazily load {root} from {importer} because {module} \
                     may still be evaluating"
                ),
            ),
            GraphError::Async(module) => (
                "ERR_LAZY_MODULE_ASYNC",
                format!(
                    "Cannot lazily load {root} from {importer} because {module} \
                     uses top-level await"
                ),
            ),
        };

        return ResolutionError::new(code, message).throw_plain(ctx);
    }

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
/// stay in the QuickJS module list because modules cannot be unloaded, so each
/// identity declares at most one probe that settles.
pub(crate) fn evaluate_sync<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    load: SyncLoad<'_>,
) -> Result<Object<'js>> {
    let resolution = ModuleResolution::state(ctx)?;
    let evaluation = &resolution.evaluation;

    if let Some(result) = evaluation.settled(ctx, identity, load) {
        return result;
    }

    // Internal and lazy probes import private built-ins on behalf of trusted callers.
    // Lazy callers are authorized before reaching this point.
    let prefix = match load {
        SyncLoad::Require { .. } => PROBE_PREFIX,
        SyncLoad::Internal | SyncLoad::Lazy { .. } => INTERNAL_PROBE_PREFIX,
    };
    let target = json_string(identity);
    let source = if load.facade() {
        format!(
            "export * from {target};\nexport {{ default }} from {target};\n\
             export const __esModule = true;\n"
        )
    } else {
        format!("export * as namespace from {target};\n")
    };

    evaluation.begin(resolution.is_builtin(identity));

    // Declaring the probe loads and resolves the target graph without linking it.
    let probe = match Module::declare(ctx.clone(), evaluation.next_probe(prefix), source) {
        Ok(probe) => probe,
        Err(error) => {
            evaluation.end(RootOutcome::Failed);

            return Err(error);
        }
    };

    let checked = match load {
        SyncLoad::Internal => Ok(Vec::new()),
        SyncLoad::Require { .. } => evaluation.check_graph(ctx, &resolution, identity, false),
        SyncLoad::Lazy { .. } => evaluation.check_graph(ctx, &resolution, identity, true),
    };

    match checked {
        Ok(walked) => {
            let mut unevaluated = evaluation.unevaluated.borrow_mut();

            for module in walked {
                unevaluated.remove(&module);
            }
        }
        Err(error) => {
            evaluation.end(RootOutcome::Failed);

            if let GraphError::Async(module) = &error {
                evaluation.settle(identity, load, Settled::Async(module.clone()));
            }

            return Err(graph_error(ctx, error, identity, load));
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
            let namespace: Object = if load.facade() {
                namespace
            } else {
                namespace.get("namespace")?
            };

            evaluation.settle(
                identity,
                load,
                Settled::Namespace(Persistent::save(ctx, namespace.clone())),
            );

            Ok(namespace)
        }
        // Node rethrows the original evaluation error on every later require().
        PromiseState::Rejected => match promise.result::<Value>() {
            Some(Err(Error::Exception)) => {
                let error = ctx.catch();

                evaluation.settle(
                    identity,
                    load,
                    Settled::Failed(Persistent::save(ctx, error.clone())),
                );

                Err(ctx.throw(error))
            }
            Some(Err(error)) => Err(error),
            _ => Err(Exception::throw_message(ctx, "Module evaluation failed")),
        },
        // A dependency loaded elsewhere is still waiting on top-level await.
        PromiseState::Pending => {
            evaluation.settle(identity, load, Settled::Async(identity.to_owned()));

            Err(graph_error(
                ctx,
                GraphError::Async(identity.to_owned()),
                identity,
                load,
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

    resolution.evaluation.begin(resolution.is_builtin(identity));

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
        // SAFETY: QuickJS passes a NUL-terminated specifier that outlives this callback.
        let specifier = unsafe { std::ffi::CStr::from_ptr(filename) };
        let builtin = specifier
            .to_str()
            .is_ok_and(|specifier| resolution.is_builtin(specifier));

        resolution.evaluation.begin(builtin);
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
