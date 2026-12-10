use rquickjs::{Ctx, Object, Result, Value};
use tuki_macros::op;

use crate::module_loader::{commonjs, resolver::ModuleResolution};

/// Resolve a `require()` request to `[identity, filename]`.
#[op]
pub fn commonjs_resolve(ctx: Ctx<'_>, base: String, specifier: String) -> Result<Vec<String>> {
    let (identity, filename) = commonjs::resolve(&ctx, &base, &specifier)?;

    Ok(vec![identity, filename])
}

/// Prepare a resolved file for `require()` without executing it.
#[op]
pub fn commonjs_load<'js>(ctx: Ctx<'js>, identity: String) -> Result<Object<'js>> {
    commonjs::load(&ctx, &identity)
}

#[op]
pub fn commonjs_require_module<'js>(
    ctx: Ctx<'js>,
    identity: String,
    parent: String,
) -> Result<Object<'js>> {
    commonjs::require_module(&ctx, &identity, &parent)
}

#[op]
pub fn commonjs_builtin<'js>(ctx: Ctx<'js>, name: String) -> Result<Object<'js>> {
    commonjs::require_builtin(&ctx, &name)
}

/// Convert a `createRequire()` filename to `[identity, filename]`.
#[op]
pub fn commonjs_identity(ctx: Ctx<'_>, input: String) -> Result<Vec<String>> {
    let (identity, filename) = commonjs::require_identity(&ctx, &input)?;

    Ok(vec![identity, filename])
}

#[op]
pub fn commonjs_lookup_paths(directory: String) -> Vec<String> {
    commonjs::lookup_paths(&directory)
}

/// Public `node:` modules available in this runtime, using Node's naming.
#[op]
pub fn builtin_modules(ctx: Ctx<'_>) -> Result<Vec<String>> {
    Ok(ModuleResolution::state(&ctx)?.registry.node_builtins())
}

#[op]
pub fn is_builtin_module(ctx: Ctx<'_>, name: Value<'_>) -> Result<bool> {
    let Some(name) = name.as_string() else {
        return Ok(false);
    };

    Ok(ModuleResolution::state(&ctx)?
        .registry
        .is_node_builtin(&name.to_string()?))
}
