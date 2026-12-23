//! CommonJS execution support owned by the core module system.
//!
//! `tuki:core/commonjs` implements `Module`, `require`, and the CommonJS cache in
//! JavaScript. This file provides the native parts: wrapper compilation, resolution,
//! synthetic ES modules for CommonJS sources, and synchronous ESM loading.

use std::{
    borrow::Cow,
    cell::RefCell,
    collections::{BTreeSet, HashMap, HashSet},
    rc::Rc,
};

use libjs_sys::libjs_rust::api::{Gc, Module, Script};

use super::{
    analysis::{MediaType, ModuleFormat},
    evaluation::{self, SyncLoad},
    identity,
    resolver::{ModuleResolution, ResolutionError, ResolveMode},
    source::{self, SourceMetadata, SourceOrigin},
    source_map::SourceMaps,
    syntax, synthetic,
};
use crate::{
    runtime::host::{self, HostState},
    values::{Ctx, Error, Function, Object, Result, Value, utf16},
};

/// The specifier appended to ES modules that use `require` without declaring it.
pub(crate) const REQUIRE_SPECIFIER: &str = "tuki:core/require";
pub(crate) const REQUIRE_SPECIFIER_LITERAL: &str = "\"tuki:core/require\"";
/// Per-module require providers are named after the importing module.
pub(crate) const REQUIRE_PREFIX: &str = "tuki:core/require|";
pub(crate) const LOADER_MODULE: &str = "tuki:core/commonjs";
// The header shares the first source line, so every other line keeps its number.
// The stack formatter removes its width from first-line columns.
const WRAPPER_HEADER: &str = "(function (exports, require, module, __filename, __dirname) {";

#[derive(Default)]
pub(crate) struct CommonJs {
    /// JavaScript prepared while declaring a synthetic module, used by its first execution.
    sources: RefCell<HashMap<String, String>>,
    exports: RefCell<HashMap<String, Rc<Vec<String>>>>,
    /// ES modules that received a module-local `require` binding.
    injected: RefCell<HashSet<String>>,
}

impl CommonJs {
    pub fn release(&self) {
        self.sources.borrow_mut().clear();
    }

    pub fn inject(&self, identity: &str) {
        self.injected.borrow_mut().insert(identity.to_owned());
    }

    pub fn is_injected(&self, identity: &str) -> bool {
        self.injected.borrow().contains(identity)
    }
}

/// The lazily evaluated `tuki:core/commonjs` namespace.
fn loader(ctx: Ctx<'_>) -> Result<Object<'_>> {
    let host = HostState::get(ctx.vm())?;

    if let Some(namespace) = host.commonjs_loader.get() {
        return Ok(Object::from_raw(ctx, namespace));
    }

    let namespace = evaluation::evaluate_sync(ctx, LOADER_MODULE, SyncLoad::Internal)?;

    host.commonjs_loader.set(Some(namespace.raw()));

    Ok(namespace)
}

fn call_loader<'js>(ctx: Ctx<'js>, name: &str, arguments: &[Value<'js>]) -> Result<Value<'js>> {
    let function: Function = loader(ctx)?.get(name)?;

    function.call(ctx.undefined(), arguments)
}

fn filename(identity: &str) -> String {
    identity::file_path(identity)
        .ok()
        .and_then(|path| path.to_str().map(str::to_owned))
        .unwrap_or_else(|| identity.to_owned())
}

/// Execute a CommonJS entrypoint with `require.main` set to its module.
pub(crate) fn run_main(ctx: Ctx<'_>, identity: &str) -> Result<()> {
    let arguments = [ctx.string(identity), ctx.string(&filename(identity))];

    call_loader(ctx, "runMain", &arguments)?;

    Ok(())
}

/// Declare the ESM view of a CommonJS module. Its source runs through the CommonJS
/// cache when the ESM graph evaluates, never during declaration.
pub(crate) fn declare(ctx: Ctx<'_>, identity: &str, javascript: String) -> Result<Gc<Module>> {
    let resolution = host::resolution(ctx)?;
    let names = export_names(&resolution, identity, &javascript);

    resolution
        .commonjs
        .exports
        .borrow_mut()
        .insert(identity.to_owned(), names.clone());
    resolution
        .commonjs
        .sources
        .borrow_mut()
        .insert(identity.to_owned(), javascript);

    let mut declared = vec!["default", "module.exports"];

    declared.extend(names.iter().map(String::as_str));

    synthetic::create(ctx, identity, &declared, |ctx, identity, exports| {
        let resolution = host::resolution(ctx)?;
        let names = resolution
            .commonjs
            .exports
            .borrow()
            .get(identity)
            .cloned()
            .unwrap_or_default();
        let list = crate::values::Array::from_iter(ctx, names.iter().map(String::as_str))?;
        let arguments = [
            ctx.string(identity),
            ctx.string(&filename(identity)),
            list.as_value(),
        ];

        // The loader reads named exports after execution. They are snapshots.
        let values: Object = call_loader(ctx, "importCommonJs", &arguments)?
            .as_object()
            .ok_or_else(|| Error::type_error("CommonJS exports must be an array"))?;
        let value: Value = values.get_index(0)?;

        exports.set("default", value.clone())?;
        exports.set("module.exports", value)?;

        for (index, name) in names.iter().enumerate() {
            let value: Value = values.get_index(index as u32 + 1)?;

            exports.set(name, value)?;
        }

        Ok(())
    })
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

    let path = identity::file_path(identity).ok()?;
    let text = oxc_resolver::FileSystem::read_to_string(resolution.files(), &path).ok()?;

    (source::detect_format(identity, analysis, &text) == ModuleFormat::CommonJs).then_some(text)
}

/// Declare the provider of a module-local `require` for an injected ES module.
pub(crate) fn declare_require(ctx: Ctx<'_>, name: &str) -> Result<Gc<Module>> {
    synthetic::create(ctx, name, &["default"], |ctx, name, exports| {
        let identity = name.strip_prefix(REQUIRE_PREFIX).unwrap_or_default();
        let arguments = [ctx.string(identity), ctx.string(&filename(identity))];
        let require = call_loader(ctx, "moduleRequire", &arguments)?;

        exports.set("default", require)
    })
}

fn error(code: &'static str, message: String) -> Error {
    ResolutionError::new(code, message).into_plain_error()
}

/// Resolve a `require()` request. Returns the canonical identity and its filename.
pub(crate) fn resolve(ctx: Ctx<'_>, base: &str, specifier: &str) -> Result<(String, String)> {
    let resolution = host::resolution(ctx)?;
    let identity = resolution.resolve(base, specifier, ResolveMode::Require, false)?;
    let filename = filename(&identity);

    Ok((identity, filename))
}

pub(crate) fn resolve_extensions(
    ctx: Ctx<'_>,
    base: &str,
    specifier: &str,
    extensions: &[String],
) -> Result<(String, String)> {
    let resolution = host::resolution(ctx)?;
    let identity = resolution.resolve_with_extensions(
        base,
        specifier,
        ResolveMode::Require,
        false,
        Some(extensions),
    )?;
    let filename = filename(&identity);
    Ok((identity, filename))
}

/// Compile or parse a resolved file for `require()`.
pub(crate) fn load<'js>(ctx: Ctx<'js>, identity: &str) -> Result<Object<'js>> {
    let resolution = host::resolution(ctx)?;
    let descriptor = Object::new(ctx)?;
    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let mut analysis = source::analyze(&resolution, &metadata)?;
    let path = identity
        .split(['?', '#'])
        .next()
        .unwrap_or(identity)
        .to_ascii_lowercase();

    match analysis.media_type {
        MediaType::Json => {
            let host = HostState::get(ctx.vm())?;
            let cached = host.json.borrow_mut(ctx.vm()).remove(identity);
            let value = match cached {
                Some(value) => Value::from_raw(ctx, value),
                None => super::json::parse_json(ctx, identity, read(&resolution, identity)?)?,
            };

            descriptor.define("kind", "json")?;
            descriptor.define("value", value)?;

            return Ok(descriptor);
        }
        MediaType::TypeScriptDeclaration => {
            let message = analysis.validate().err().unwrap_or_default();

            return Err(source::validation_error(identity, message).into());
        }
        // JSX and TSX files are always ES modules, which require() loads as such.
        MediaType::Jsx | MediaType::Tsx => {
            descriptor.define("kind", "esm")?;

            return Ok(descriptor);
        }
        MediaType::JavaScript | MediaType::TypeScript => {}
        // Node runs files with other extensions as CommonJS JavaScript.
        _ if path.ends_with(".node") => {
            let path = identity::file_path(identity)?;
            let wrapper = Function::new(ctx, "loadNativeAddon", 5, move |args| {
                let ctx = args.ctx();
                let module = args
                    .get(2)
                    .as_object()
                    .ok_or_else(|| Error::type_error("Expected CommonJS module"))?;
                let exports = crate::ops::load_native_addon(ctx, &path, args.get(0))?;
                module.set("exports", exports)?;
                Ok(ctx.undefined())
            })?;
            descriptor.define("kind", "commonjs")?;
            descriptor.define("wrapper", wrapper)?;
            return Ok(descriptor);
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
            let text = read(&resolution, identity)?;

            if source::detect_format(identity, analysis, &text) != ModuleFormat::CommonJs {
                descriptor.define("kind", "esm")?;

                return Ok(descriptor);
            }

            source::javascript(ctx, identity, analysis, Cow::Owned(text), true)?.into_owned()
        }
    };

    descriptor.define("kind", "commonjs")?;
    descriptor.define("wrapper", compile_wrapper(ctx, identity, javascript)?)?;

    Ok(descriptor)
}

/// The JSON value an import already parsed for `identity`, which the first `require()`
/// shares without loading the file again.
pub(crate) fn imported_json<'js>(ctx: Ctx<'js>, identity: &str) -> Result<Option<Object<'js>>> {
    let host = HostState::get(ctx.vm())?;
    let Some(value) = host.json.borrow_mut(ctx.vm()).remove(identity) else {
        return Ok(None);
    };
    let descriptor = Object::new(ctx)?;

    descriptor.define("kind", "json")?;
    descriptor.define("value", Value::from_raw(ctx, value))?;

    Ok(Some(descriptor))
}

/// Compile a source that a module hook loaded for `require()`, in the format it named.
/// An ES module is declared from the source, and the caller evaluates it.
pub(crate) fn load_hooked<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    format: Option<&str>,
    text: String,
) -> Result<Object<'js>> {
    let resolution = host::resolution(ctx)?;
    let descriptor = Object::new(ctx)?;
    let mut analysis = source::hooked_analysis(&resolution, identity, format)?;

    // Node runs files with other extensions as CommonJS JavaScript.
    if format.is_none()
        && !matches!(
            analysis.media_type,
            MediaType::JavaScript | MediaType::TypeScript | MediaType::Json
        )
    {
        analysis.media_type = MediaType::JavaScript;
        analysis.format = ModuleFormat::CommonJs;
        analysis.transformation = super::analysis::Transformation::None;
    }

    analysis
        .validate()
        .map_err(|message| source::validation_error(identity, message))?;

    if analysis.media_type == MediaType::Json {
        descriptor.define("kind", "json")?;
        descriptor.define("value", super::json::parse_json(ctx, identity, text)?)?;

        return Ok(descriptor);
    }

    if source::detect_format(identity, analysis, &text) != ModuleFormat::CommonJs {
        super::loader::cached_or_create(ctx, identity, |ctx| {
            source::declare_analyzed(ctx, identity, analysis, Cow::Owned(text))
        })?;
        descriptor.define("kind", "esm")?;

        return Ok(descriptor);
    }

    let javascript = source::javascript(ctx, identity, analysis, Cow::Owned(text), true)?;

    descriptor.define("kind", "commonjs")?;
    descriptor.define(
        "wrapper",
        compile_wrapper(ctx, identity, javascript.into_owned())?,
    )?;

    Ok(descriptor)
}

fn read(resolution: &ModuleResolution, identity: &str) -> Result<String> {
    identity::file_path(identity)
        .and_then(|path| oxc_resolver::FileSystem::read_to_string(resolution.files(), &path))
        .map_err(|cause| {
            error(
                "MODULE_NOT_FOUND",
                format!("{}: {cause}", filename(identity)),
            )
        })
}

/// Compile the Node module wrapper without running module code.
///
/// The header shares the first line, so every source line keeps its original number
/// in stack traces and source maps.
pub(crate) fn compile_wrapper<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    mut javascript: String,
) -> Result<Function<'js>> {
    // Replacing the shebang marker with a comment keeps its line and columns.
    if javascript.starts_with("#!") {
        javascript.replace_range(..2, "//");
    }

    let wrapped = format!("{WRAPPER_HEADER}{javascript}\n}})");

    SourceMaps::register_first_line_offset(ctx, identity, WRAPPER_HEADER.len() as u32)?;
    SourceMaps::register_source(ctx, identity, &wrapped)?;
    SourceMaps::register_linked_map(ctx, identity, &javascript)?;

    let script = Script::parse_with_filename(ctx.vm(), &utf16(&wrapped), ctx.realm()?, identity)
        .map_err(|errors| evaluation::parse_error(identity, &errors))?;
    // Evaluating the parenthesized function expression creates the function without
    // calling it.
    let value = ctx
        .vm()
        .run_script(script, None)
        .map_err(|error| Error::from_throw(ctx, error))?;

    Value::from_raw(ctx, value)
        .as_function()
        .ok_or_else(|| Error::type_error("CommonJS wrapper did not produce a function"))
}

/// Synchronously evaluate an ES module for `require()` and return its namespace.
pub(crate) fn require_module<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    parent: &str,
) -> Result<Object<'js>> {
    evaluation::require_namespace(ctx, identity, parent)
}

/// Evaluate a public built-in module for `require()`.
pub(crate) fn require_builtin<'js>(ctx: Ctx<'js>, name: &str) -> Result<Object<'js>> {
    evaluation::evaluate_sync(ctx, name, SyncLoad::Require { parent: name })
}

/// Convert a `createRequire()` path or file URL into an identity and filename.
pub(crate) fn require_identity(
    vfs: Option<&crate::vfs::Vfs>,
    input: &str,
) -> Result<(String, String)> {
    let directory = input.ends_with('/') || input.ends_with(std::path::MAIN_SEPARATOR);
    let identity = identity::source_identity(vfs, input, false)
        .map_err(|cause| error("ERR_INVALID_ARG_VALUE", format!("{input}: {cause}")))?;
    let identity = if directory {
        let mut url = identity::parse_file_url(&identity)
            .map_err(|cause| error("ERR_INVALID_ARG_VALUE", cause.to_string()))?;

        if !url.pathname().ends_with('/') {
            url.set_pathname(Some(&format!("{}/", url.pathname())))
                .map_err(|_| error("ERR_INVALID_ARG_VALUE", "Invalid file URL path".into()))?;
        }

        tuki_url_native::Url::parse("noop.js", Some(url.as_str()))
            .map_err(|cause| error("ERR_INVALID_ARG_VALUE", cause.to_string()))?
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
pub(crate) fn cached_json<'js>(ctx: Ctx<'js>, identity: &str) -> Result<Option<Value<'js>>> {
    let host = HostState::get(ctx.vm())?;

    if host.commonjs_loader.get().is_none() {
        return Ok(None);
    }

    let value = call_loader(ctx, "cachedExports", &[ctx.string(&filename(identity))])?;

    Ok((!value.is_undefined()).then_some(value))
}
