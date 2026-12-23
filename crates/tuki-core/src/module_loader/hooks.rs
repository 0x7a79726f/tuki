//! ES module loading through hooks registered with `module.registerHooks()`.
//!
//! The hook chains run in JavaScript, in the dispatcher that `node:module` registers
//! while at least one hook exists. Without one, imports only check an empty cell.
//! Built-in modules never run hooks for their own imports, and a URL that a hook
//! returns passes the same private module checks as any other import.

use std::borrow::Cow;

use libjs_sys::libjs_rust::api::{Gc, Module};

use super::{
    identity, loader,
    resolver::{ModuleResolution, ResolutionError, ResolveMode, validate_attributes},
    source, webassembly,
};
use crate::{
    runtime::host::HostState,
    values::{Ctx, Error, Function, Object, Result, Value},
};

/// Install or remove the dispatcher. `node:module` calls this when the first hook is
/// registered and after the last one is deregistered.
pub(crate) fn register(ctx: Ctx<'_>, dispatcher: Option<Object<'_>>) -> Result<()> {
    HostState::get(ctx.vm())?
        .module_hooks
        .set(dispatcher.map(|dispatcher| dispatcher.raw()));

    Ok(())
}

/// The dispatcher for imports made by `base`, unless no hooks are registered or `base`
/// is a built-in module.
pub(crate) fn dispatcher<'js>(
    ctx: Ctx<'js>,
    resolution: &ModuleResolution,
    base: &str,
) -> Result<Option<Object<'js>>> {
    let Some(dispatcher) = HostState::get(ctx.vm())?.module_hooks.get() else {
        return Ok(None);
    };

    if resolution.registry.get(base).is_some() {
        return Ok(None);
    }

    Ok(Some(Object::from_raw(ctx, dispatcher)))
}

fn call<'js>(
    dispatcher: &Object<'js>,
    name: &str,
    arguments: &[Value<'js>],
) -> Result<Object<'js>> {
    let function: Function = dispatcher.get(name)?;

    function
        .call(dispatcher.as_value(), arguments)?
        .as_object()
        .ok_or_else(|| Error::type_error("Module hooks must return an object"))
}

fn optional_string<'js>(ctx: Ctx<'js>, value: Option<&str>) -> Value<'js> {
    value.map_or_else(|| ctx.undefined(), |value| ctx.string(value))
}

/// The module identity of a URL that the resolve chain returned. Built-in names pass the
/// private module check for the real importer, whatever `parentURL` the hooks used.
pub(crate) fn hooked_identity(
    resolution: &ModuleResolution,
    base: &str,
    url: &str,
) -> std::result::Result<String, ResolutionError> {
    if let Some(result) = resolution.registry.resolve(base, url) {
        return result
            .map(str::to_owned)
            .map_err(|cause| ResolutionError::new("ERR_ACCESS_DENIED", cause.to_string()));
    }

    if url.starts_with("node:") || url.starts_with("tuki:") {
        return Err(ResolutionError::new(
            "ERR_UNKNOWN_BUILTIN_MODULE",
            format!("No such built-in module: {url}"),
        ));
    }

    if identity::is_file_url(url) {
        return identity::parse_file_url(url)
            .map(String::from)
            .map_err(|cause| ResolutionError::new("ERR_INVALID_URL", cause.to_string()));
    }

    Ok(url.to_owned())
}

/// The default resolve step of an import: `[url, format]`.
pub(crate) fn default_resolve(
    resolution: &ModuleResolution,
    base: &str,
    specifier: &str,
) -> Result<(String, Option<&'static str>)> {
    // A hook may pass any parentURL to the next step. Resolving from a built-in would
    // grant its private module access.
    if resolution.registry.get(base).is_some() {
        return Err(ResolutionError::new(
            "ERR_INVALID_ARG_VALUE",
            format!("parentURL cannot be a built-in module: {base}"),
        )
        .into());
    }

    let identity = resolution.resolve(base, specifier, ResolveMode::Import, false)?;

    // Like Node, ESM resolution of a built-in reports no format.
    let format = if resolution.registry.get(&identity).is_some() {
        None
    } else {
        source::node_format(resolution, &identity, true)?
    };

    Ok((identity, format))
}

pub(crate) fn load_module(
    ctx: Ctx<'_>,
    dispatcher: Object<'_>,
    resolution: &ModuleResolution,
    base: &str,
    specifier: &str,
    attribute_keys: &[String],
    kind: Option<&str>,
) -> Result<Gc<Module>> {
    let attributes = Object::new(ctx)?;

    if let Some(kind) = kind {
        attributes.set("type", kind)?;
    }

    // Node's main entry has no parent.
    let parent = (base != "tuki:main").then_some(base);
    let resolved = call(
        &dispatcher,
        "resolveImport",
        &[
            ctx.string(specifier),
            optional_string(ctx, parent),
            attributes.as_value(),
        ],
    )?;
    let url: String = resolved.get("url")?;
    let format: Option<String> = resolved.get("format")?;
    let identity = hooked_identity(resolution, base, &url)?;

    validate_attributes(&identity, attribute_keys, kind)?;

    let load = || {
        call(
            &dispatcher,
            "loadImport",
            &[
                ctx.string(&url),
                optional_string(ctx, format.as_deref()),
                attributes.as_value(),
            ],
        )
    };

    // Node runs the load hooks for built-ins too, then loads the built-in itself.
    if resolution.registry.get(&identity).is_some() {
        if !loader::is_declared(ctx.vm(), &identity) {
            load()?;
        }

        return loader::module_for_identity(ctx, resolution, &identity);
    }

    loader::cached_or_create(ctx, &identity, |ctx| {
        let loaded = load()?;
        let format: Option<String> = loaded.get("format")?;

        if format.as_deref() == Some("wasm") && webassembly::is_webassembly(resolution, &identity) {
            return webassembly::declare(ctx, &identity);
        }

        let text: String = loaded.get("source")?;
        let analysis = source::hooked_analysis(resolution, &identity, format.as_deref())?;

        source::declare_analyzed(ctx, &identity, analysis, Cow::Owned(text))
    })
}
