use tuki_macros::op;

use crate::{
    module_loader::commonjs,
    runtime::host,
    values::{Ctx, Error, Function, Object, Result, Value},
};

/// Resolve a `require()` request to `[identity, filename]`.
#[op]
pub fn commonjs_resolve(ctx: Ctx<'_>, base: String, specifier: String) -> Result<Vec<String>> {
    let (identity, filename) = commonjs::resolve(ctx, &base, &specifier)?;

    Ok(vec![identity, filename])
}

#[op]
pub fn commonjs_resolve_extensions(
    ctx: Ctx<'_>,
    base: String,
    specifier: String,
    extensions: Vec<String>,
) -> Result<Vec<String>> {
    let (identity, filename) = commonjs::resolve_extensions(ctx, &base, &specifier, &extensions)?;
    Ok(vec![identity, filename])
}

#[op]
pub fn commonjs_compile<'js>(
    ctx: Ctx<'js>,
    identity: String,
    source: String,
) -> Result<Function<'js>> {
    if !identity.starts_with("file:") {
        return Err(Error::type_error(
            "CommonJS compilation requires a file identity",
        ));
    }
    commonjs::compile_wrapper(ctx, &identity, source)
}

/// Prepare a resolved file for `require()` without executing it.
#[op]
pub fn commonjs_load<'js>(ctx: Ctx<'js>, identity: String) -> Result<Object<'js>> {
    commonjs::load(ctx, &identity)
}

#[op]
pub fn commonjs_require_module<'js>(
    ctx: Ctx<'js>,
    identity: String,
    parent: String,
) -> Result<Object<'js>> {
    commonjs::require_module(ctx, &identity, &parent)
}

#[op]
pub fn commonjs_builtin<'js>(ctx: Ctx<'js>, name: String) -> Result<Object<'js>> {
    commonjs::require_builtin(ctx, &name)
}

/// Convert a `createRequire()` filename to `[identity, filename]`.
#[op]
pub fn commonjs_identity(ctx: Ctx<'_>, input: String) -> Result<Vec<String>> {
    let vfs = crate::vfs::current(ctx)?;
    let (identity, filename) = commonjs::require_identity(vfs.as_deref(), &input)?;

    Ok(vec![identity, filename])
}

#[op]
pub fn commonjs_lookup_paths(directory: String) -> Vec<String> {
    commonjs::lookup_paths(&directory)
}

/// Public `node:` modules available in this runtime, using Node's naming.
#[op]
pub fn builtin_modules(ctx: Ctx<'_>) -> Result<Vec<String>> {
    Ok(host::resolution(ctx)?.registry.node_builtins())
}

#[op]
pub fn is_builtin_module(ctx: Ctx<'_>, name: Value<'_>) -> Result<bool> {
    let Some(name) = name.as_string() else {
        return Ok(false);
    };

    Ok(host::resolution(ctx)?.registry.is_node_builtin(&name))
}

/// `module.stripTypeScriptTypes()`. Returns `["ok", code, sourceMapDataUrl]`,
/// `["invalid", message]` for a syntax error, `["unsupported", message]` for syntax that
/// strip mode cannot erase, or `["unavailable"]` without TypeScript support.
#[op]
pub fn strip_typescript_types(
    code: String,
    transform: bool,
    source_map: bool,
    source_url: String,
) -> Vec<String> {
    #[cfg(feature = "typescript")]
    {
        use tuki_transpiler::strip::{self, StripError};

        let failure = |error: StripError| match error {
            StripError::Invalid(message) => vec!["invalid".to_owned(), message],
            StripError::Unsupported(message) => vec!["unsupported".to_owned(), message],
        };

        if !transform {
            return match strip::strip_types(&code) {
                Ok(output) => vec!["ok".to_owned(), output, String::new()],
                Err(error) => failure(error),
            };
        }

        if let Err(error) = strip::check_syntax(&code) {
            return failure(error);
        }

        let options = tuki_transpiler::TranspileOptions {
            only_remove_type_imports: true,
            ..Default::default()
        };

        match tuki_transpiler::transpile(&code, &source_url, &options) {
            Ok(output) => {
                let map = if source_map {
                    output.source_map.to_data_url()
                } else {
                    String::new()
                };

                vec!["ok".to_owned(), output.javascript, map]
            }
            Err(error) => vec!["invalid".to_owned(), error.to_string()],
        }
    }

    #[cfg(not(feature = "typescript"))]
    {
        let _ = (code, transform, source_map, source_url);

        vec!["unavailable".to_owned()]
    }
}

/// Register the loader of WebAssembly ES modules. See
/// [`crate::module_loader::webassembly::register_loader`].
#[op]
pub fn register_webassembly_loader(ctx: Ctx<'_>, loader: Object<'_>) -> Result<()> {
    crate::module_loader::webassembly::register_loader(ctx, loader)
}

/// Install the `module.registerHooks()` dispatcher, or remove it with `undefined`.
#[op]
pub fn register_module_hooks(ctx: Ctx<'_>, dispatcher: Value<'_>) -> Result<()> {
    crate::module_loader::hooks::register(ctx, dispatcher.as_object())
}

/// The default resolve step of an import: `[url, format]`.
#[op]
pub fn module_default_resolve<'js>(
    ctx: Ctx<'js>,
    base: String,
    specifier: String,
) -> Result<Vec<Value<'js>>> {
    let resolution = host::resolution(ctx)?;
    let (url, format) =
        crate::module_loader::hooks::default_resolve(&resolution, &base, &specifier)?;
    let format = format.map_or_else(|| ctx.undefined(), |format| ctx.string(format));

    Ok(vec![ctx.string(&url), format])
}

/// The format Node reports for a module URL, or `undefined` when it has none.
#[op]
pub fn module_format(ctx: Ctx<'_>, identity: String, detect: bool) -> Result<Option<String>> {
    let resolution = host::resolution(ctx)?;
    let format = crate::module_loader::source::node_format(&resolution, &identity, detect)?;

    Ok(format.map(str::to_owned))
}

/// The identity `require()` loads for a URL that the resolve chain returned. Built-in
/// names are checked against `base` for private module access.
#[op]
pub fn module_hooked_identity(ctx: Ctx<'_>, base: String, url: String) -> Result<String> {
    let resolution = host::resolution(ctx)?;

    Ok(crate::module_loader::hooks::hooked_identity(
        &resolution,
        &base,
        &url,
    )?)
}

/// Prepare a source that a load hook returned for `require()`.
#[op]
pub fn commonjs_load_source<'js>(
    ctx: Ctx<'js>,
    identity: String,
    format: Option<String>,
    source: String,
) -> Result<Object<'js>> {
    commonjs::load_hooked(ctx, &identity, format.as_deref(), source)
}

/// The JSON descriptor of a file that an import already parsed, if any.
#[op]
pub fn commonjs_imported_json<'js>(ctx: Ctx<'js>, identity: String) -> Result<Option<Object<'js>>> {
    commonjs::imported_json(ctx, &identity)
}
