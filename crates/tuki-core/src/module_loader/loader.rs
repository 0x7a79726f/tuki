//! LibJS host hooks for module loading and `import.meta`.
//!
//! Every static import, dynamic import, and synchronous load goes through
//! [`load_module`], which resolves with access control, validates import attributes,
//! and returns the one module record of each canonical identity. LibJS owns linking,
//! evaluation, evaluation state, and cycle handling.

use std::{ffi::c_void, ptr::NonNull};

use libjs_sys::ak::Utf16String;
use libjs_sys::libjs_rust::api::{
    self, Gc, ImportedModulePayload, ImportedModuleReferrer, MarkedVec, Module, ModuleRequest,
    PropertyKey, ScriptOrModule, SourceTextModule, Utf16View, Vm, finish_loading_imported_module,
};

use super::{
    commonjs, hooks, lazy,
    resolver::{ModuleResolution, ResolutionError, ResolveMode, validate_attributes},
    source, webassembly,
};
use crate::{
    runtime::host::{self, HostState},
    values::{Ctx, Error, Function, Result},
};

pub(crate) fn install(vm: &Vm) {
    vm.set_host_load_imported_module(load_imported_module);
    vm.set_host_get_import_meta_properties(import_meta_properties);
    vm.set_host_get_supported_import_attributes(supported_import_attributes);
}

fn supported_import_attributes(_: &Vm) -> Vec<Utf16String> {
    vec![Utf16String::from_utf8("type")]
}

/// The identity of the module or script that made a request.
fn referrer_identity(vm: &Vm, referrer: ImportedModuleReferrer) -> String {
    match referrer {
        ImportedModuleReferrer::CyclicModule(module) => module.filename().to_owned(),
        ImportedModuleReferrer::Script(script) => script.filename().to_owned(),
        ImportedModuleReferrer::Realm(_) => match vm.get_active_script_or_module() {
            ScriptOrModule::Module(module) => module.filename().to_owned(),
            ScriptOrModule::Script(script) => script.filename().to_owned(),
            ScriptOrModule::Empty => "tuki:main".to_owned(),
        },
    }
}

fn load_imported_module(
    vm: &Vm,
    referrer: ImportedModuleReferrer,
    request: &ModuleRequest,
    _: Option<NonNull<c_void>>,
    payload: ImportedModulePayload,
) {
    let ctx = match Ctx::new(vm) {
        Ok(ctx) => ctx,
        Err(error) => {
            finish_loading_imported_module(
                vm,
                referrer,
                request,
                payload,
                vm.throw_completion_with_message(api::ErrorKind::Error, error.to_string()),
            );
            return;
        }
    };
    // The main module registry is VM-wide. Context code must not accidentally
    // populate it with module records bound to a secondary realm.
    let base = referrer_identity(vm, referrer);
    let realm = match referrer {
        ImportedModuleReferrer::Script(script) => Some(script.realm()),
        ImportedModuleReferrer::Realm(realm) => Some(realm),
        ImportedModuleReferrer::CyclicModule(_) => HostState::get(vm)
            .ok()
            .and_then(|host| host.main_realm.get()),
    };
    let main = HostState::get(vm)
        .ok()
        .and_then(|host| host.main_realm.get());
    if base.starts_with(crate::realms::SCRIPT_PREFIX) || (main.is_some() && realm != main) {
        let error = Error::type_error("A dynamic import callback was not specified")
            .with_code("ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING");
        finish_loading_imported_module(vm, referrer, request, payload, Err(error.into_throw(ctx)));
        return;
    }
    let specifier = Utf16View::of_fly_string(&request.module_specifier).to_utf8();
    let mut kind = None;
    let mut keys = Vec::new();

    for attribute in &request.attributes {
        let key = Utf16View::of_string(&attribute.key).to_utf8();

        if key == "type" {
            kind = Some(Utf16View::of_string(&attribute.value).to_utf8());
        }

        keys.push(key);
    }

    let result = load_module(ctx, &base, &specifier, &keys, kind.as_deref())
        .map_err(|error| error.into_throw(ctx));

    finish_loading_imported_module(vm, referrer, request, payload, result);
}

/// Resolve `specifier` from `base` and return its module record.
pub(crate) fn load_module(
    ctx: Ctx<'_>,
    base: &str,
    specifier: &str,
    attribute_keys: &[String],
    kind: Option<&str>,
) -> Result<Gc<Module>> {
    let resolution = host::resolution(ctx)?;

    if specifier == commonjs::REQUIRE_SPECIFIER && resolution.commonjs.is_injected(base) {
        let identity = format!("{}{base}", commonjs::REQUIRE_PREFIX);

        return cached_or_create(ctx, &identity, |ctx| {
            commonjs::declare_require(ctx, &identity)
        });
    }

    if specifier == lazy::LAZY_SPECIFIER
        && let Some(provider) = lazy::resolve(&resolution, base)
    {
        return cached_or_create(ctx, &provider, |ctx| lazy::declare(ctx, &provider));
    }

    if specifier == webassembly::INSTANCE_SPECIFIER
        && webassembly::is_webassembly(&resolution, base)
    {
        let name = webassembly::instance_module_name(base);

        return cached_or_create(ctx, &name, |ctx| webassembly::declare_instance(ctx, &name));
    }

    if let Some(hooks) = hooks::dispatcher(ctx, &resolution, base)? {
        return hooks::load_module(
            ctx,
            hooks,
            &resolution,
            base,
            specifier,
            attribute_keys,
            kind,
        );
    }

    let identity = resolution.resolve(base, specifier, ResolveMode::Import, false)?;

    // Attributes are validated on every request, including cached modules.
    validate_attributes(&identity, attribute_keys, kind)?;

    module_for_identity(ctx, &resolution, &identity)
}

/// The module record of a resolved identity, creating it on first use.
pub(crate) fn module_for_identity(
    ctx: Ctx<'_>,
    resolution: &ModuleResolution,
    identity: &str,
) -> Result<Gc<Module>> {
    cached_or_create(ctx, identity, |ctx| {
        if let Some(module) = resolution.registry.get(identity) {
            return module.load(ctx);
        }

        if webassembly::is_webassembly(resolution, identity) {
            return webassembly::declare(ctx, identity);
        }

        if identity.starts_with("file:") {
            let source = source::load_file(resolution, identity).map_err(|error| match error {
                crate::error::TukiError::Resolution(error) => Error::from(error),
                error => Error::message(error.to_string()),
            })?;

            return source::declare(ctx, source)?.raw(ctx);
        }

        Err(ResolutionError::new(
            "ERR_MODULE_NOT_FOUND",
            format!("Cannot find module {identity:?}"),
        )
        .into())
    })
}

pub(crate) fn cached_or_create(
    ctx: Ctx<'_>,
    identity: &str,
    create: impl FnOnce(Ctx<'_>) -> Result<Gc<Module>>,
) -> Result<Gc<Module>> {
    let host = HostState::get(ctx.vm())?;

    if let Some(module) = host.modules.borrow().get(identity) {
        return Ok(*module);
    }

    let module = create(ctx)?;
    let mut modules = host.modules.borrow_mut(ctx.vm());

    // Module hooks run JavaScript while a record is created, and that code may load the
    // same identity. The first record stays, so an identity never has two records.
    if let Some(existing) = modules.get(identity) {
        return Ok(*existing);
    }

    modules.insert(identity.to_owned(), module);

    Ok(module)
}

/// Whether a module record exists for `identity`.
pub(crate) fn is_declared(vm: &Vm, identity: &str) -> bool {
    HostState::get(vm).is_ok_and(|host| host.modules.borrow().contains_key(identity))
}

fn import_meta_properties<'vm>(
    vm: &'vm Vm,
    module: Gc<SourceTextModule>,
) -> MarkedVec<'vm, (PropertyKey, api::Value)> {
    let properties = MarkedVec::new(vm);
    let Ok(ctx) = Ctx::new(vm) else {
        vm.request_interrupt();
        return properties;
    };
    let identity = module.filename().to_owned();

    // Property creation runs no user code. A failure leaves import.meta without them.
    let _ = meta_properties(ctx, &identity, &properties);

    properties
}

fn meta_properties(
    ctx: Ctx<'_>,
    identity: &str,
    properties: &MarkedVec<'_, (PropertyKey, api::Value)>,
) -> Result<()> {
    let resolution = host::resolution(ctx)?;
    let base = identity.to_owned();
    let weak = std::rc::Rc::downgrade(&resolution);
    let resolve = Function::new(ctx, "resolve", 1, move |arguments| {
        let ctx = arguments.ctx();
        let specifier = arguments.next().to_string()?;
        let resolution = weak
            .upgrade()
            .ok_or_else(|| Error::message("Module resolver is unavailable"))?;
        let identity = resolution.resolve(&base, &specifier, ResolveMode::Import, true)?;

        Ok(ctx.string(&identity))
    })?;

    // Node only defines the path properties for file modules.
    if super::identity::is_file_url(identity)
        && let Ok(filename) = super::identity::file_path(identity)
    {
        if let Some(dirname) = filename.parent() {
            let dirname = ctx.string(&dirname.to_string_lossy());

            properties.push((PropertyKey::from_utf8("dirname"), dirname.raw()));
        }

        let filename = ctx.string(&filename.to_string_lossy());

        properties.push((PropertyKey::from_utf8("filename"), filename.raw()));
    }

    properties.push((PropertyKey::from_utf8("url"), ctx.string(identity).raw()));
    properties.push((PropertyKey::from_utf8("resolve"), resolve.as_value().raw()));

    Ok(())
}
