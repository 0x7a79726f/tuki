//! CommonJS execution support owned by the core module system.
//!
//! `tuki:core/commonjs` implements `Module`, `require`, and the CommonJS cache in
//! JavaScript. This file provides the native parts: wrapper compilation, resolution,
//! synthetic ES modules for CommonJS sources, and synchronous ESM loading.

use std::{
    borrow::Cow,
    cell::RefCell,
    collections::{BTreeSet, HashMap, HashSet},
    ffi::CString,
    rc::Rc,
};

use rquickjs::{
    Array, Ctx, Exception, Function, Module, Object, Persistent, Result, Value,
    module::{Declarations, Declared, Exports, ModuleDef},
    qjs,
};

use super::{
    analysis::{MediaType, ModuleFormat},
    evaluation::{self, SyncLoad},
    identity,
    resolver::{ModuleResolution, ResolutionError, ResolveMode},
    source::{self, SourceMetadata, SourceOrigin},
    source_map::SourceMaps,
    syntax,
};

/// The specifier appended to ES modules that use `require` without declaring it.
pub(crate) const REQUIRE_SPECIFIER: &str = "tuki:core/require";
pub(crate) const REQUIRE_SPECIFIER_LITERAL: &str = "\"tuki:core/require\"";
/// Per-module require providers are named after the importing module.
pub(crate) const REQUIRE_PREFIX: &str = "tuki:core/require|";
pub(crate) const LOADER_MODULE: &str = "tuki:core/commonjs";
// QuickJS treats a starting line of zero as one, so the header shares the first source
// line. The stack formatter removes its width from first-line columns.
const WRAPPER_HEADER: &str = "(function (exports, require, module, __filename, __dirname) {";

#[derive(Default)]
pub(crate) struct CommonJs {
    loader: RefCell<Option<Persistent<Object<'static>>>>,
    /// JavaScript prepared while declaring a synthetic module, used by its first execution.
    sources: RefCell<HashMap<String, String>>,
    exports: RefCell<HashMap<String, Rc<Vec<String>>>>,
    /// JSON values parsed for ESM imports, shared with the first CommonJS require.
    json: RefCell<HashMap<String, Persistent<Value<'static>>>>,
    /// ES modules that received a module-local `require` binding.
    injected: RefCell<HashSet<String>>,
}

impl CommonJs {
    pub fn release(&self) {
        self.loader.borrow_mut().take();
        self.json.borrow_mut().clear();
    }

    pub fn inject(&self, identity: &str) {
        self.injected.borrow_mut().insert(identity.to_owned());
    }

    pub fn is_injected(&self, identity: &str) -> bool {
        self.injected.borrow().contains(identity)
    }

    pub fn store_json<'js>(&self, ctx: &Ctx<'js>, identity: &str, value: Value<'js>) {
        self.json
            .borrow_mut()
            .insert(identity.to_owned(), Persistent::save(ctx, value));
    }

    pub fn has_loader(&self) -> bool {
        self.loader.borrow().is_some()
    }
}

/// The lazily evaluated `tuki:core/commonjs` namespace.
fn loader<'js>(ctx: &Ctx<'js>) -> Result<Object<'js>> {
    let resolution = ModuleResolution::state(ctx)?;
    let cached = resolution.commonjs.loader.borrow().clone();

    if let Some(namespace) = cached {
        return namespace.restore(ctx);
    }

    let namespace = evaluation::evaluate_sync(ctx, LOADER_MODULE, SyncLoad::Internal)?;

    *resolution.commonjs.loader.borrow_mut() = Some(Persistent::save(ctx, namespace.clone()));

    Ok(namespace)
}

fn call_loader<'js, A, R>(ctx: &Ctx<'js>, name: &str, arguments: A) -> Result<R>
where
    A: rquickjs::function::IntoArgs<'js>,
    R: rquickjs::FromJs<'js>,
{
    let function: Function = loader(ctx)?.get(name)?;

    function.call(arguments)
}

fn filename(identity: &str) -> String {
    identity::file_path(identity)
        .ok()
        .and_then(|path| path.to_str().map(str::to_owned))
        .unwrap_or_else(|| identity.to_owned())
}

/// Execute a CommonJS entrypoint with `require.main` set to its module.
pub(crate) fn run_main(ctx: &Ctx<'_>, identity: &str) -> Result<()> {
    call_loader(ctx, "runMain", (identity, filename(identity)))
}

/// Declare the ESM view of a CommonJS module. Its source runs through the CommonJS
/// cache when the ESM graph evaluates, never during declaration.
pub(crate) fn declare<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: String,
) -> Result<Module<'js, Declared>> {
    let resolution = ModuleResolution::state(ctx)?;
    let names = export_names(&resolution, identity, &javascript);

    resolution
        .commonjs
        .exports
        .borrow_mut()
        .insert(identity.to_owned(), names);
    resolution
        .commonjs
        .sources
        .borrow_mut()
        .insert(identity.to_owned(), javascript);

    Module::declare_def::<CommonJsModule, _>(ctx.clone(), identity)
}

/// Named exports detected statically, including CommonJS re-exports of other CommonJS files.
fn export_names(
    resolution: &ModuleResolution,
    identity: &str,
    javascript: &str,
) -> Rc<Vec<String>> {
    if let Some(names) = resolution.commonjs.exports.borrow().get(identity) {
        return names.clone();
    }

    let mut names = BTreeSet::new();
    let mut visited = HashSet::from([identity.to_owned()]);
    let mut pending = vec![(identity.to_owned(), syntax::commonjs_exports(javascript))];

    while let Some((base, exports)) = pending.pop() {
        names.extend(exports.names);

        for specifier in exports.reexports {
            let Ok(target) = resolution.resolve(&base, &specifier, ResolveMode::Require, false)
            else {
                continue;
            };

            if !target.starts_with("file:") || !visited.insert(target.clone()) {
                continue;
            }

            if let Some(text) = commonjs_text(resolution, &target) {
                pending.push((target, syntax::commonjs_exports(&text)));
            }
        }
    }

    names.remove("default");
    names.remove("module.exports");

    Rc::new(names.into_iter().collect())
}

/// Source text of a re-export target when it is a JavaScript CommonJS file.
/// TypeScript targets are analyzed as written, without transformation.
fn commonjs_text(resolution: &ModuleResolution, identity: &str) -> Option<String> {
    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let analysis = source::analyze(resolution, &metadata).ok()?;

    if !matches!(
        analysis.media_type,
        MediaType::JavaScript | MediaType::TypeScript
    ) {
        return None;
    }

    let text = std::fs::read_to_string(identity::file_path(identity).ok()?).ok()?;

    (source::detect_format(identity, analysis, &text) == ModuleFormat::CommonJs).then_some(text)
}

struct CommonJsModule;

impl ModuleDef for CommonJsModule {
    fn declare<'js>(declarations: &Declarations<'js>) -> Result<()> {
        let module = declarations.module();
        let identity: String = module.name()?;
        let resolution = ModuleResolution::state(module.ctx())?;
        let names = resolution.commonjs.exports.borrow().get(&identity).cloned();

        declarations.declare("default")?;
        declarations.declare("module.exports")?;

        for name in names.iter().flat_map(|names| names.iter()) {
            declarations.declare(name.as_str())?;
        }

        Ok(())
    }

    fn evaluate<'js>(ctx: &Ctx<'js>, exports: &Exports<'js>) -> Result<()> {
        let identity: String = exports.module().name()?;
        let resolution = ModuleResolution::state(ctx)?;
        let names = resolution
            .commonjs
            .exports
            .borrow()
            .get(&identity)
            .cloned()
            .unwrap_or_default();
        let list = Array::new(ctx.clone())?;

        for (index, name) in names.iter().enumerate() {
            list.set(index, name.as_str())?;
        }

        // The loader reads named exports after execution. They are snapshots.
        let values: Array = call_loader(
            ctx,
            "importCommonJs",
            (identity.as_str(), filename(&identity), list),
        )?;
        let value: Value = values.get(0)?;

        exports.export("default", value.clone())?;
        exports.export("module.exports", value)?;

        for (index, name) in names.iter().enumerate() {
            let value: Value = values.get(index + 1)?;

            exports.export(name.as_str(), value)?;
        }

        Ok(())
    }
}

/// Declare the provider of a module-local `require` for an injected ES module.
pub(crate) fn declare_require<'js>(ctx: &Ctx<'js>, name: &str) -> Result<Module<'js, Declared>> {
    Module::declare_def::<RequireModule, _>(ctx.clone(), name)
}

struct RequireModule;

impl ModuleDef for RequireModule {
    fn declare<'js>(declarations: &Declarations<'js>) -> Result<()> {
        declarations.declare("default")?;

        Ok(())
    }

    fn evaluate<'js>(ctx: &Ctx<'js>, exports: &Exports<'js>) -> Result<()> {
        let name: String = exports.module().name()?;
        let identity = name.strip_prefix(REQUIRE_PREFIX).unwrap_or_default();
        let require: Function = call_loader(ctx, "moduleRequire", (identity, filename(identity)))?;

        exports.export("default", require)?;

        Ok(())
    }
}

fn throw(ctx: &Ctx<'_>, code: &'static str, message: String) -> rquickjs::Error {
    ResolutionError::new(code, message).throw_plain(ctx)
}

/// Resolve a `require()` request. Returns the canonical identity and its filename.
pub(crate) fn resolve(ctx: &Ctx<'_>, base: &str, specifier: &str) -> Result<(String, String)> {
    let resolution = ModuleResolution::state(ctx)?;
    let identity = resolution
        .resolve(base, specifier, ResolveMode::Require, false)
        .map_err(|error| error.throw(ctx))?;
    let filename = filename(&identity);

    Ok((identity, filename))
}

/// Compile or parse a resolved file for `require()`.
pub(crate) fn load<'js>(ctx: &Ctx<'js>, identity: &str) -> Result<Object<'js>> {
    let resolution = ModuleResolution::state(ctx)?;
    let descriptor = Object::new(ctx.clone())?;
    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let mut analysis = source::analyze(&resolution, &metadata).map_err(|error| error.throw(ctx))?;
    let path = identity
        .split(['?', '#'])
        .next()
        .unwrap_or(identity)
        .to_ascii_lowercase();

    match analysis.media_type {
        MediaType::Json => {
            let cached = resolution.commonjs.json.borrow_mut().remove(identity);
            let value = match cached {
                Some(value) => value.restore(ctx)?,
                None => super::json::parse_json(ctx, identity, read(ctx, identity)?)?,
            };

            descriptor.set("kind", "json")?;
            descriptor.set("value", value)?;

            return Ok(descriptor);
        }
        MediaType::TypeScriptDeclaration | MediaType::Jsx | MediaType::Tsx => {
            let message = analysis.validate().err().unwrap_or_default();

            return Err(source::validation_error(identity, message).throw(ctx));
        }
        MediaType::JavaScript | MediaType::TypeScript => {}
        // Node runs files with other extensions as CommonJS JavaScript.
        _ if path.ends_with(".node") => {
            return Err(throw(
                ctx,
                "ERR_DLOPEN_DISABLED",
                format!(
                    "Cannot load native addon {}: native addons are not supported",
                    filename(identity)
                ),
            ));
        }
        _ => {
            analysis.media_type = MediaType::JavaScript;
            analysis.format = ModuleFormat::CommonJs;
            analysis.transformation = super::analysis::Transformation::None;
        }
    }

    let prepared = resolution.commonjs.sources.borrow_mut().remove(identity);
    let javascript = match prepared {
        Some(javascript) => javascript,
        None => {
            let text = read(ctx, identity)?;

            if source::detect_format(identity, analysis, &text) != ModuleFormat::CommonJs {
                descriptor.set("kind", "esm")?;

                return Ok(descriptor);
            }

            source::javascript(ctx, identity, analysis, Cow::Owned(text), true)?.into_owned()
        }
    };

    descriptor.set("kind", "commonjs")?;
    descriptor.set("wrapper", compile_wrapper(ctx, identity, javascript)?)?;

    Ok(descriptor)
}

fn read(ctx: &Ctx<'_>, identity: &str) -> Result<String> {
    identity::file_path(identity)
        .and_then(std::fs::read_to_string)
        .map_err(|error| {
            throw(
                ctx,
                "MODULE_NOT_FOUND",
                format!("{}: {error}", filename(identity)),
            )
        })
}

/// Compile the Node module wrapper without running module code.
///
/// The header occupies line zero, so every source line and column keeps its original
/// position in stack traces and source maps.
fn compile_wrapper<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    mut javascript: String,
) -> Result<Function<'js>> {
    // Replacing the shebang marker with a comment keeps its line and columns.
    if javascript.starts_with("#!") {
        javascript.replace_range(..2, "//");
    }

    let wrapped = CString::new(format!("{WRAPPER_HEADER}{javascript}\n}})"))?;

    SourceMaps::register_first_line_offset(ctx, identity, WRAPPER_HEADER.len() as u32)?;

    let filename = CString::new(identity)?;
    let mut options = qjs::JSEvalOptions {
        version: qjs::JS_EVAL_OPTIONS_VERSION as _,
        eval_flags: qjs::JS_EVAL_TYPE_GLOBAL as _,
        filename: filename.as_ptr(),
        line_num: 1,
    };
    // SAFETY: The source and filename are NUL terminated and outlive this synchronous
    // call on the owning context. Evaluating the parenthesized function expression
    // creates the function without calling it. JS_Eval2 returns an owned value.
    let raw = unsafe {
        qjs::JS_Eval2(
            ctx.as_raw().as_ptr(),
            wrapped.as_ptr(),
            wrapped.as_bytes().len() as _,
            &mut options,
        )
    };
    // SAFETY: The returned value belongs to this context and is consumed once.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        return Err(rquickjs::Error::Exception);
    }

    value
        .into_function()
        .ok_or_else(|| Exception::throw_type(ctx, "CommonJS wrapper did not produce a function"))
}

/// Synchronously evaluate an ES module for `require()` and return its namespace.
///
/// A module with a default export and no `__esModule` export is returned through a
/// facade namespace that adds `__esModule: true`, as Node does.
pub(crate) fn require_module<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    parent: &str,
) -> Result<Object<'js>> {
    let namespace = evaluation::evaluate_sync(
        ctx,
        identity,
        SyncLoad::Require {
            parent,
            facade: false,
        },
    )?;

    if namespace.contains_key("module.exports")? {
        return Ok(namespace);
    }

    if namespace.contains_key("default")? && !namespace.contains_key("__esModule")? {
        return evaluation::evaluate_sync(
            ctx,
            identity,
            SyncLoad::Require {
                parent,
                facade: true,
            },
        );
    }

    Ok(namespace)
}

/// Evaluate a public built-in module for `require()`.
pub(crate) fn require_builtin<'js>(ctx: &Ctx<'js>, name: &str) -> Result<Object<'js>> {
    evaluation::evaluate_sync(
        ctx,
        name,
        SyncLoad::Require {
            parent: name,
            facade: false,
        },
    )
}

/// Convert a `createRequire()` path or file URL into an identity and filename.
pub(crate) fn require_identity(ctx: &Ctx<'_>, input: &str) -> Result<(String, String)> {
    let directory = input.ends_with('/') || input.ends_with(std::path::MAIN_SEPARATOR);
    let identity = identity::source_identity(input, false)
        .map_err(|error| throw(ctx, "ERR_INVALID_ARG_VALUE", format!("{input}: {error}")))?;
    let identity = if directory {
        let mut url = url::Url::parse(&identity)
            .map_err(|error| throw(ctx, "ERR_INVALID_ARG_VALUE", error.to_string()))?;

        if !url.path().ends_with('/') {
            url.set_path(&format!("{}/", url.path()));
        }

        url.join("noop.js")
            .map_err(|error| throw(ctx, "ERR_INVALID_ARG_VALUE", error.to_string()))?
            .into()
    } else {
        identity
    };
    let filename = filename(&identity);

    Ok((identity, filename))
}

/// Node's `node_modules` lookup directories for a module directory.
pub(crate) fn lookup_paths(directory: &str) -> Vec<String> {
    std::path::Path::new(directory)
        .ancestors()
        .filter(|path| path.file_name().is_none_or(|name| name != "node_modules"))
        .map(|path| path.join("node_modules").to_string_lossy().into_owned())
        .collect()
}

/// ESM JSON evaluation shares values already parsed by `require()`.
pub(crate) fn cached_json<'js>(ctx: &Ctx<'js>, identity: &str) -> Result<Option<Value<'js>>> {
    let resolution = ModuleResolution::state(ctx)?;

    if !resolution.commonjs.has_loader() {
        return Ok(None);
    }

    let value: Value = call_loader(ctx, "cachedExports", (filename(identity),))?;

    Ok((!value.is_undefined()).then_some(value))
}
