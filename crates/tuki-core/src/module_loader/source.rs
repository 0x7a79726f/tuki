use std::{borrow::Cow, fs, path::Path};

use rquickjs::{Ctx, Error, Module, module::Declared};

use super::{
    analysis::{MediaType, ModuleAnalysis},
    source_map::SourceMaps,
};
use crate::{error::TukiError, types::Result};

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
        let mut analysis = ModuleAnalysis::new(self.identity, self.content_type);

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
    path.canonicalize()?
        .into_os_string()
        .into_string()
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid module path"))
}

pub fn canonical_source_identity(path: &str) -> std::io::Result<String> {
    match canonical_file_identity(Path::new(path)) {
        Ok(identity) => return Ok(identity),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let absolute = std::env::current_dir()?.join(path);
    let mut normalized = std::path::PathBuf::new();

    for component in absolute.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component),
        }
    }

    normalized
        .into_os_string()
        .into_string()
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid module path"))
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
        .map_err(|message| TukiError::Module(format!("{identity}: {message}")))?;

    Ok(ModuleSource {
        metadata,
        text: Cow::Owned(fs::read_to_string(identity)?),
    })
}

pub fn declare<'js>(
    ctx: &Ctx<'js>,
    source: ModuleSource<'_>,
) -> rquickjs::Result<Module<'js, Declared>> {
    let identity = source.metadata.identity;
    let analysis = source.metadata.analyze();
    let loading_error = |message: String| Error::new_loading_message(identity, message);

    analysis.validate().map_err(loading_error)?;

    if analysis.should_transpile() {
        #[cfg(feature = "typescript")]
        {
            let output = tuki_transpiler::transpile(&source.text, identity, &Default::default())
                .map_err(|error| loading_error(error.to_string()))?;

            SourceMaps::register(ctx, identity, output.source_map, &output.javascript)?;

            return Module::declare(ctx.clone(), identity, output.javascript);
        }

        #[cfg(not(feature = "typescript"))]
        return Err(loading_error(
            "Runtime TypeScript support is disabled; rebuild with the typescript feature".into(),
        ));
    }

    Module::declare(ctx.clone(), identity, source.text.as_ref())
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

pub(crate) fn evaluate_bootstrap(ctx: &Ctx<'_>, identity: &str) -> rquickjs::Result<()> {
    use rquickjs::{FromJs, Promise, Value, qjs};
    use std::ffi::CString;

    let name = CString::new(identity)?;

    // Module::import derives its referrer from a JS stack frame, which construction
    // does not have. The validated bootstrap identity supplies its owning referrer.
    // SAFETY: This runs outside module-loader callbacks on the owning context. Both
    // C strings live through the call, and JS_LoadModule returns an owned value.
    let raw = unsafe {
        qjs::JS_LoadModule(
            ctx.as_raw().as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            qjs::JS_UNDEFINED,
        )
    };
    // SAFETY: The returned value belongs to this context and is consumed exactly once.
    let value = unsafe { Value::from_raw(ctx.clone(), raw) };

    if value.is_exception() {
        return Err(Error::Exception);
    }

    Promise::from_js(ctx, value)?.finish::<()>()
}
