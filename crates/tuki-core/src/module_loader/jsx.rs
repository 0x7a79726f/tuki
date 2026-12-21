//! JSX transform options from pragma comments or a TypeScript project file.

use std::path::Path;

use oxc_resolver::CompilerOptions;
use tuki_transpiler::{JsxRuntime, JsxTransformOptions};

/// Options for a file whose pragmas select `runtime`. Oxc applies the pragma values,
/// such as the factory or import source, while it transforms the file.
pub(crate) fn pragma_options(runtime: JsxRuntime) -> JsxTransformOptions {
    JsxTransformOptions {
        runtime,
        ..JsxTransformOptions::enable()
    }
}

/// Options for TypeScript's `jsx`, `jsxFactory`, `jsxFragmentFactory` and
/// `jsxImportSource` compiler options. Modes that leave JSX in the output cannot run.
pub(crate) fn project_options(
    path: &Path,
    options: &CompilerOptions,
) -> Result<JsxTransformOptions, String> {
    let Some(mode) = options.jsx.as_deref() else {
        return Err(format!(
            "JSX requires a @jsxImportSource, @jsx or @jsxRuntime pragma, or \
             compilerOptions.jsx, which {} does not set",
            path.display()
        ));
    };
    let mut jsx = JsxTransformOptions::enable();

    match mode.to_ascii_lowercase().as_str() {
        "react" => {
            jsx.runtime = JsxRuntime::Classic;
            jsx.pragma = options.jsx_factory.clone();
            jsx.pragma_frag = options.jsx_fragment_factory.clone();
        }
        "react-jsx" | "react-jsxdev" => {
            jsx.runtime = JsxRuntime::Automatic;
            jsx.import_source = options.jsx_import_source.clone();
            jsx.development = mode.eq_ignore_ascii_case("react-jsxdev");
            jsx.conform();
        }
        _ => {
            return Err(format!(
                "{}: compilerOptions.jsx {mode:?} cannot run; use \"react\", \"react-jsx\" or \
                 \"react-jsxdev\"",
                path.display()
            ));
        }
    }

    Ok(jsx)
}
