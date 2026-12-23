//! Synchronous, on-demand loading of built-in modules for trusted built-ins.
//!
//! `tuki:core/lazy` is not a registered module. The resolver maps it to a provider named
//! after the importing module, and only for private built-in importers. The provider
//! reads its own module name to learn the importer, so authorization comes from the
//! registry's ownership metadata and never from a string supplied by JavaScript.
//! Userland cannot name a provider because unregistered `tuki:` names fail resolution.

use libjs_sys::libjs_rust::api::{Gc, Module};

use super::{
    evaluation::{self, SyncLoad},
    registry::Access,
    resolver::{ModuleResolution, ResolutionError},
    synthetic,
};
use crate::{
    runtime::host,
    values::{Ctx, Error, Function, Result, Value},
};

pub(crate) const LAZY_SPECIFIER: &str = "tuki:core/lazy";
/// Lazy loader providers are named after the importing built-in.
pub(crate) const LAZY_PREFIX: &str = "tuki:core/lazy|";

/// Map `tuki:core/lazy` to the importer's provider when the importer may use it.
pub(crate) fn resolve(resolution: &ModuleResolution, base: &str) -> Option<String> {
    let importer = resolution.registry.get(base)?;

    // Public built-ins could hand the loader to userland by re-exporting it.
    if importer.access != Access::Private {
        return None;
    }

    Some(format!("{LAZY_PREFIX}{}", importer.name))
}

pub(crate) fn declare(ctx: Ctx<'_>, name: &str) -> Result<Gc<Module>> {
    synthetic::create(ctx, name, &["lazyModule"], |ctx, name, exports| {
        let resolution = host::resolution(ctx)?;

        // The resolver only produces provider names for registered private importers.
        let importer = name
            .strip_prefix(LAZY_PREFIX)
            .and_then(|importer| resolution.registry.get(importer))
            .filter(|importer| importer.access == Access::Private)
            .ok_or_else(|| Error::message("Invalid lazy module provider"))?
            .name;
        let lazy_module = Function::new(ctx, "lazyModule", 1, move |arguments| {
            let ctx = arguments.ctx();
            let specifier = arguments.next();

            lazy_module(ctx, importer, specifier).map(|getter| getter.as_value())
        })?;

        exports.set("lazyModule", lazy_module.as_value())
    })
}

/// Authorize `specifier` for `importer` and return a getter for its namespace.
fn lazy_module<'js>(
    ctx: Ctx<'js>,
    importer: &'static str,
    specifier: Value<'js>,
) -> Result<Function<'js>> {
    let Some(specifier) = specifier.as_string() else {
        return Err(Error::type_error(
            "The lazy module specifier must be a string",
        ));
    };
    let resolution = host::resolution(ctx)?;

    let target = match resolution.registry.resolve(importer, &specifier) {
        Some(Ok(target)) => target,
        Some(Err(cause)) => {
            let message = format!("{cause} (requested {specifier:?} from {importer:?})");

            return Err(ResolutionError::new("ERR_ACCESS_DENIED", message).into_plain_error());
        }
        None => {
            let message = format!("Unknown built-in module {specifier:?}");

            return Err(
                ResolutionError::new("ERR_UNKNOWN_BUILTIN_MODULE", message).into_plain_error()
            );
        }
    };

    // The getter captures only static names, so it retains no JavaScript values.
    Function::new(ctx, target, 0, move |arguments| {
        let ctx = arguments.ctx();

        evaluation::evaluate_sync(ctx, target, SyncLoad::Lazy { importer })
            .map(|namespace| namespace.as_value())
    })
}
