//! WebAssembly files imported as ES modules, as Node implements the WebAssembly ESM
//! integration: the module's imports become imports of other modules, and its exports
//! become the module's exports.
//!
//! Core reads the file and declares a JavaScript facade for it, like Node's dynamic
//! module. The extension that provides WebAssembly registers the loader that compiles
//! and instantiates the module.

use std::{fs::File, io::Read, path::Path};

use libjs_sys::libjs_rust::api::{Gc, Module};

use super::{analysis::PackageType, identity, resolver::ModuleResolution, source, synthetic};
use crate::{
    runtime::host::HostState,
    values::{Ctx, Error, Function, Object, Result, Uint8Array, Value},
};

/// The facade's import of the function that instantiates its WebAssembly module.
pub(crate) const INSTANCE_SPECIFIER: &str = "tuki:core/webassembly";
/// The instantiating module of each facade is named after the facade.
const INSTANCE_PREFIX: &str = "tuki:core/webassembly|";

/// Register the loader of WebAssembly ES modules. Only the extension that provides
/// WebAssembly calls this, once, while the runtime bootstraps.
///
/// `loader.describe(identity, filename, bytes)` compiles the module and returns the
/// module names it imports from and its export names, as `[imports, exports]`.
/// `loader.instantiate(identity, namespaces, namespace)` instantiates it with the
/// namespaces of the imported modules by name, and returns its export values in order.
pub fn register_loader(ctx: Ctx<'_>, loader: Object<'_>) -> Result<()> {
    let state = HostState::get(ctx.vm())?;

    if state.webassembly_loader.get().is_some() {
        return Err(Error::message(
            "A WebAssembly module loader is already registered",
        ));
    }

    state.webassembly_loader.set(Some(loader.raw()));
    Ok(())
}

fn loader(ctx: Ctx<'_>) -> Result<Option<Object<'_>>> {
    let state = HostState::get(ctx.vm())?;

    Ok(state
        .webassembly_loader
        .get()
        .map(|loader| Object::from_raw(ctx, loader)))
}

/// Whether `identity` is a WebAssembly file. As in Node, a file without an extension is
/// one if it starts with the WebAssembly magic bytes, unless its package is CommonJS.
pub(crate) fn is_webassembly(resolution: &ModuleResolution, identity: &str) -> bool {
    if !identity.starts_with("file:") {
        return false;
    }

    let Ok(path) = identity::file_path(identity) else {
        return false;
    };

    match path.extension() {
        Some(extension) => extension.eq_ignore_ascii_case("wasm"),
        None => {
            starts_with_magic(resolution, &path)
                && !matches!(
                    resolution.package_type(&path),
                    Ok(Some(PackageType::CommonJs))
                )
        }
    }
}

fn starts_with_magic(resolution: &ModuleResolution, path: &Path) -> bool {
    if let Some(vfs) = resolution.vfs().filter(|vfs| vfs.contains(path)) {
        return vfs
            .read(path)
            .is_ok_and(|bytes| bytes.starts_with(b"\0asm"));
    }

    let mut magic = [0; 4];

    File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_ok_and(|()| magic == *b"\0asm")
}

/// Declare the facade of the WebAssembly file `identity`.
pub(crate) fn declare(ctx: Ctx<'_>, identity: &str) -> Result<Gc<Module>> {
    let Some(loader) = loader(ctx)? else {
        return Err(source::validation_error(
            identity,
            "ERR_UNKNOWN_FILE_EXTENSION: Unsupported module media type: WebAssembly".into(),
        )
        .into());
    };
    let filename = identity::file_path(identity)?;
    let resolution = crate::runtime::host::resolution(ctx)?;
    let bytes = resolution
        .files()
        .read_bytes(&filename)
        .map_err(|error| Error::message(error.to_string()))?;

    let describe: Function<'_> = loader.get("describe")?;
    let arguments = [
        ctx.string(identity),
        ctx.string(&filename.to_string_lossy()),
        Uint8Array::new(ctx, &bytes)?.as_value(),
    ];
    let description = describe.call(loader.as_value(), &arguments)?;
    let description = description
        .as_object()
        .ok_or_else(|| Error::type_error("Expected a WebAssembly module description"))?;
    let imports: Vec<String> = description.get_index(0)?;
    let exports: Vec<String> = description.get_index(1)?;

    source::declare_javascript(ctx, identity, &facade(identity, &imports, &exports))
}

fn literal(text: &str) -> String {
    serde_json::to_string(text).expect("a string serializes")
}

/// The facade imports each module the WebAssembly module imports from, and itself for
/// its own namespace. Its exports stay in their temporal dead zone until the module
/// is instantiated, which happens when the facade is evaluated.
fn facade(identity: &str, imports: &[String], exports: &[String]) -> String {
    let mut source = format!(
        "import instantiate from {};\nimport * as $self from {};\n",
        literal(INSTANCE_SPECIFIER),
        literal(identity),
    );

    for (index, module) in imports.iter().enumerate() {
        source += &format!("import * as $import_{index} from {};\n", literal(module));
    }

    for (index, name) in exports.iter().enumerate() {
        source += &format!(
            "let $export_{index};\nexport {{ $export_{index} as {} }};\n",
            literal(name)
        );
    }

    let namespaces: Vec<String> = imports
        .iter()
        .enumerate()
        .map(|(index, module)| format!("{}: $import_{index}", literal(module)))
        .collect();
    source += &format!(
        "const $values = instantiate({{ __proto__: null, {} }}, $self);\n",
        namespaces.join(", ")
    );

    for index in 0..exports.len() {
        source += &format!("$export_{index} = $values[{index}];\n");
    }

    source
}

/// The module whose default export instantiates the facade `facade`.
pub(crate) fn instance_module_name(facade: &str) -> String {
    format!("{INSTANCE_PREFIX}{facade}")
}

pub(crate) fn declare_instance(ctx: Ctx<'_>, name: &str) -> Result<Gc<Module>> {
    synthetic::create(ctx, name, &["default"], |ctx, name, exports| {
        let identity = name
            .strip_prefix(INSTANCE_PREFIX)
            .unwrap_or_default()
            .to_owned();
        let instantiate = Function::new(ctx, "instantiate", 2, move |arguments| {
            let ctx = arguments.ctx();
            let loader = loader(ctx)?
                .ok_or_else(|| Error::message("The WebAssembly module loader is unavailable"))?;
            let instantiate: Function<'_> = loader.get("instantiate")?;
            let namespaces: Value<'_> = arguments.next();
            let namespace: Value<'_> = arguments.next();

            instantiate.call(
                loader.as_value(),
                &[ctx.string(&identity), namespaces, namespace],
            )
        })?;

        exports.set("default", instantiate.as_value())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn facade_imports_and_exports_by_name() {
        let source = facade(
            "file:///a.wasm",
            &["./env.js".into()],
            &["add".into(), "not an identifier".into()],
        );

        assert!(source.contains("import * as $self from \"file:///a.wasm\";"));
        assert!(source.contains("import * as $import_0 from \"./env.js\";"));
        assert!(source.contains("export { $export_1 as \"not an identifier\" };"));
        assert!(
            source.contains("instantiate({ __proto__: null, \"./env.js\": $import_0 }, $self)")
        );
        assert!(source.contains("$export_0 = $values[0];"));
    }
}
