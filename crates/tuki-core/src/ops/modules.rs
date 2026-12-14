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
pub fn commonjs_identity(input: String) -> Result<Vec<String>> {
    let (identity, filename) = commonjs::require_identity(&input)?;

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
