use std::{borrow::Cow, fs, path::Path};

use rquickjs::{Ctx, Error, Module, module::Declared};

use super::resolver::ResolutionError;
use super::{
    analysis::{MediaType, ModuleAnalysis},
    source_map::SourceMaps,
};
use crate::types::Result;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceOrigin {
    File,
    Memory,
    Embedded,
}

pub struct SourceMetadata<'a> {
    pub identity: &'a str,
    pub origin: SourceOrigin,
    /// Reserved for callers with MIME metadata; no remote loader is installed.
    pub content_type: Option<&'a str>,
}

pub struct ModuleSource<'a> {
    pub metadata: SourceMetadata<'a>,
    pub text: Cow<'a, str>,
}

impl<'a> SourceMetadata<'a> {
    pub fn analyze(&self) -> ModuleAnalysis {
        let path = super::identity::file_path(self.identity).ok();
        let path = path
            .as_deref()
            .and_then(Path::to_str)
            .unwrap_or(self.identity);
        let mut analysis = ModuleAnalysis::new(path, self.content_type);

        if self.origin == SourceOrigin::Memory
            && self.identity == "tuki:main"
            && analysis.media_type == MediaType::Unknown
        {
            analysis = ModuleAnalysis::new("memory.js", self.content_type);
        }

        analysis
    }
}

pub fn canonical_file_identity(path: &Path) -> std::io::Result<String> {
    let absolute = std::env::current_dir()?.join(path);

    super::identity::canonical_url(super::identity::file_url(&absolute)?, true)
}

pub fn canonical_source_identity(path: &str) -> std::io::Result<String> {
    super::identity::source_identity(path, false)
}

pub fn load_file(identity: &str) -> Result<ModuleSource<'_>> {
    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };

    metadata
        .analyze()
        .validate()
        .map_err(|message| validation_error(identity, message))?;

    Ok(ModuleSource {
        metadata,
        text: Cow::Owned(fs::read_to_string(super::identity::file_path(identity)?)?),
    })
}

pub fn declare<'js>(
    ctx: &Ctx<'js>,
    source: ModuleSource<'_>,
) -> rquickjs::Result<Module<'js, Declared>> {
    let identity = source.metadata.identity;
    let resolution = super::resolver::ModuleResolution::state(ctx)?;
    let mut analysis = source.metadata.analyze();

    let extension = identity
        .split(['?', '#'])
        .next()
        .unwrap_or(identity)
        .rsplit('.')
        .next()
        .unwrap_or_default();

    if identity.starts_with("file:")
        && (extension.eq_ignore_ascii_case("js") || extension.eq_ignore_ascii_case("ts"))
    {
        let path = super::identity::file_path(identity)
            .map_err(|error| Error::new_loading_message(identity, error.to_string()))?;
        let package_type = resolution
            .package_type(&path)
            .map_err(|error| error.throw(ctx))?;

        analysis = analysis.with_package_type(&path, package_type);
    }
    let loading_error = |message: String| {
        rquickjs::Exception::throw_message(ctx, &format!("{identity}: {message}"))
    };

    analysis
        .validate()
        .map_err(|message| validation_error(identity, message).throw(ctx))?;

    if analysis.media_type == MediaType::Json {
        return super::json::declare(ctx, identity, source.text.into_owned());
    }

    if analysis.should_transpile() {
        #[cfg(feature = "typescript")]
        {
            let output = tuki_transpiler::transpile(&source.text, identity, &Default::default())
                .map_err(|error| loading_error(error.to_string()))?;

            SourceMaps::register(ctx, identity, output.source_map, &output.javascript)?;

            return declare_javascript(ctx, identity, &output.javascript, analysis.format);
        }

        #[cfg(not(feature = "typescript"))]
        return Err(loading_error(
            "Runtime TypeScript support is disabled; rebuild with the typescript feature".into(),
        ));
    }

    declare_javascript(ctx, identity, source.text.as_ref(), analysis.format)
}

pub fn declare_builtin<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: &'static str,
    source_map: &'static str,
) -> rquickjs::Result<Module<'js, Declared>> {
    SourceMaps::register_builtin(ctx, identity, source_map, javascript)?;

    declare(
        ctx,
        ModuleSource {
            metadata: SourceMetadata {
                identity,
                origin: SourceOrigin::Embedded,
                content_type: Some("text/javascript"),
            },
            text: Cow::Borrowed(javascript),
        },
    )
}

pub(crate) fn import_module<'js>(
    ctx: &Ctx<'js>,
    base: &str,
    identity: &str,
) -> rquickjs::Result<rquickjs::Promise<'js>> {
    use rquickjs::{FromJs, Promise, Value, qjs};
    use std::ffi::CString;

    let base = CString::new(base)?;
    let name = CString::new(identity)?;

    // Module::import derives its referrer from a JS stack frame, which host entry
    // execution does not have. Use an explicit, validated referrer and the engine cache.
    // SAFETY: This runs outside module-loader callbacks on the owning context. Both
    // C strings live through the call, and JS_LoadModule returns an owned value.
    let raw = unsafe {
        qjs::JS_LoadModule(
            ctx.as_raw().as_ptr(),
            base.as_ptr(),
            name.as_ptr(),
            qjs::JS_UNDEFINED,
        )
    };
    // SAFETY: The returned value belongs to this context and is consumed exactly once.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        return Err(Error::Exception);
    }

    Promise::from_js(ctx, value)
}

pub(crate) fn evaluate_bootstrap(ctx: &Ctx<'_>, identity: &str) -> rquickjs::Result<()> {
    import_module(ctx, identity, identity)?.finish::<()>()
}

fn declare_javascript<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: &str,
    format: super::analysis::ModuleFormat,
) -> rquickjs::Result<Module<'js, Declared>> {
    if format == super::analysis::ModuleFormat::Ambiguous && parses_as_commonjs(ctx, javascript)? {
        return Err(
            validation_error(identity, "CommonJS execution is not supported".into()).throw(ctx),
        );
    }

    let module = Module::declare(ctx.clone(), identity, javascript)?;

    super::resolver::ModuleResolution::state(ctx)?.install_meta(ctx, &module, identity)?;

    Ok(module)
}

fn parses_as_commonjs(ctx: &Ctx<'_>, source: &str) -> rquickjs::Result<bool> {
    use rquickjs::{Value, qjs};
    use std::ffi::CString;

    // Node detects syntax that cannot occur in the CommonJS wrapper, including
    // static imports, import.meta, top-level await and lexical wrapper-name bindings.
    // Compile only. A successful probe must never execute dependency code.
    let source = source.strip_prefix("#!").map_or(source, |tail| {
        tail.find('\n').map_or("", |newline| &tail[newline..])
    });
    let wrapper = CString::new(format!(
        "(function(exports, require, module, __filename, __dirname) {{\n{source}\n}})"
    ))?;
    // SAFETY: Both strings are NUL terminated and live through this synchronous
    // compile-only call on the owning context. The returned value is consumed once.
    let raw = unsafe {
        qjs::JS_Eval(
            ctx.as_raw().as_ptr(),
            wrapper.as_ptr(),
            wrapper.as_bytes().len() as _,
            c"<format detection>".as_ptr(),
            (qjs::JS_EVAL_TYPE_GLOBAL | qjs::JS_EVAL_FLAG_COMPILE_ONLY) as i32,
        )
    };
    // SAFETY: JS_Eval returns an owned value in this context.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        // The module parser supplies the final diagnostic. Do not inspect mutable
        // error prototypes or invoke JavaScript while detecting source format.
        let _ = ctx.catch();

        return Ok(false);
    }

    Ok(true)
}

fn validation_error(identity: &str, message: String) -> ResolutionError {
    let code = if message.contains("CommonJS") {
        "ERR_UNSUPPORTED_MODULE_FORMAT"
    } else {
        "ERR_UNKNOWN_FILE_EXTENSION"
    };

    ResolutionError::new(code, format!("{identity}: {message}"))
}
