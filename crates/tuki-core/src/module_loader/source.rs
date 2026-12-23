use std::{borrow::Cow, path::Path};

use oxc_resolver::FileSystem;

use libjs_sys::libjs_rust::api::{Gc, Module, SourceCode, SourceTextModule};

use super::{
    analysis::{MediaType, ModuleAnalysis, ModuleFormat},
    registry::ModuleRecord,
    resolver::{ModuleResolution, ResolutionError},
    source_map::SourceMaps,
    syntax::{self, Language},
};
use crate::{
    runtime::host,
    types::Result,
    values::{self, Ctx, Error, utf16},
};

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

        // Filesystem launchers (including package bin entries) need not have
        // an extension. Treat them as JavaScript, not TypeScript, without
        // changing their identity or accepting arbitrary unknown extensions.
        if self.origin == SourceOrigin::File
            && analysis.media_type == MediaType::Unknown
            && Path::new(path).extension().is_none()
        {
            analysis = ModuleAnalysis::new("extensionless.js", None);
        }

        // An in-memory entrypoint, such as `tuki:main` or the `[eval1]` module of inline
        // code, is JavaScript unless its name says otherwise.
        if self.origin == SourceOrigin::Memory
            && analysis.media_type == MediaType::Unknown
            && (self.identity == "tuki:main" || Path::new(path).extension().is_none())
        {
            analysis = ModuleAnalysis::new("memory.js", self.content_type);
        }

        analysis
    }
}

pub fn canonical_file_identity(path: &Path) -> std::io::Result<String> {
    let absolute = std::env::current_dir()?.join(path);

    super::identity::canonical_url(None, super::identity::file_url(&absolute)?, true)
}

/// The identity of the module at `path`. Paths below the root of `vfs` resolve in that
/// embedded filesystem.
pub fn canonical_source_identity(
    vfs: Option<&crate::vfs::Vfs>,
    path: &str,
) -> std::io::Result<String> {
    super::identity::source_identity(vfs, path, false)
}

pub(crate) fn load_file<'a>(
    resolution: &ModuleResolution,
    identity: &'a str,
) -> Result<ModuleSource<'a>> {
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
        text: Cow::Owned(
            resolution
                .files()
                .read_to_string(&super::identity::file_path(identity)?)?,
        ),
    })
}

/// Apply the nearest package type to `.js`, `.ts` and extensionless JavaScript files.
pub(crate) fn analyze(
    resolution: &ModuleResolution,
    metadata: &SourceMetadata<'_>,
) -> std::result::Result<ModuleAnalysis, ResolutionError> {
    let identity = metadata.identity;
    let analysis = metadata.analyze();
    if !identity.starts_with("file:") {
        return Ok(analysis);
    }

    let path = super::identity::file_path(identity)
        .map_err(|error| ResolutionError::new("ERR_INVALID_FILE_URL_PATH", error.to_string()))?;
    let extension = path.extension().and_then(|value| value.to_str());

    if !extension
        .is_some_and(|value| value.eq_ignore_ascii_case("js") || value.eq_ignore_ascii_case("ts"))
        && !(path.extension().is_none() && analysis.media_type == MediaType::JavaScript)
    {
        return Ok(analysis);
    }

    let package_type = resolution.package_type(&path)?;

    Ok(analysis.with_package_type(&path, package_type))
}

/// Decide between ESM and CommonJS for sources without an explicit format.
///
/// Import or export syntax, `import.meta`, and top-level await select ESM. Otherwise
/// dependencies under `node_modules` are CommonJS, following Node. Other files are
/// CommonJS only when they refer to a CommonJS wrapper variable, return at top level,
/// or use TypeScript CommonJS syntax. Plain scripts stay standalone ES modules.
pub(crate) fn detect_format(identity: &str, analysis: ModuleAnalysis, text: &str) -> ModuleFormat {
    if analysis.format != ModuleFormat::Ambiguous {
        return analysis.format;
    }

    let dependency = identity.contains("/node_modules/");
    let hints = [
        "require",
        "module",
        "exports",
        "__filename",
        "__dirname",
        "export =",
        "export=",
    ];

    // Text without any CommonJS hint cannot refer to a wrapper variable.
    if !dependency && !hints.iter().any(|hint| text.contains(hint)) {
        return ModuleFormat::Esm;
    }

    let language = if analysis.media_type == MediaType::TypeScript {
        Language::TypeScript
    } else {
        Language::JavaScript
    };
    let syntax = syntax::format_syntax(text, language);

    if syntax.invalid {
        return ModuleFormat::Esm;
    }

    if syntax.typescript_commonjs {
        return ModuleFormat::CommonJs;
    }

    if syntax.module_syntax {
        return ModuleFormat::Esm;
    }

    // Like Node, a source that only parses with a top-level return is CommonJS.
    if syntax.top_level_return {
        return ModuleFormat::CommonJs;
    }

    if dependency || syntax.wrapper_reference {
        ModuleFormat::CommonJs
    } else {
        ModuleFormat::Esm
    }
}

/// Run the TypeScript or JSX transform when the media type requires it.
pub(crate) fn javascript<'a>(
    ctx: Ctx<'_>,
    identity: &str,
    analysis: ModuleAnalysis,
    text: Cow<'a, str>,
    commonjs: bool,
) -> values::Result<Cow<'a, str>> {
    if !analysis.should_transpile() {
        return Ok(text);
    }

    if let Some(javascript) = embedded_javascript(ctx, identity, commonjs)? {
        return Ok(Cow::Owned(javascript));
    }

    #[cfg(feature = "typescript")]
    {
        let resolution = host::resolution(ctx)?;
        let output = transpile(&resolution, identity, identity, analysis, &text, commonjs)?;

        SourceMaps::register(ctx, identity, output.source_map)?;

        Ok(Cow::Owned(output.javascript))
    }

    #[cfg(not(feature = "typescript"))]
    {
        let _ = (text, commonjs);

        Err(Error::message(format!(
            "{identity}: Runtime TypeScript support is disabled; rebuild with the typescript \
             feature"
        )))
    }
}

/// The JavaScript that `tuki compile` produced for an embedded module. Its source map
/// is registered with it.
fn embedded_javascript(
    ctx: Ctx<'_>,
    identity: &str,
    commonjs: bool,
) -> values::Result<Option<String>> {
    let resolution = host::resolution(ctx)?;
    let Some(vfs) = resolution.vfs() else {
        return Ok(None);
    };
    let Ok(path) = super::identity::file_path(identity) else {
        return Ok(None);
    };
    let Some(module) = vfs
        .module(&path)
        .filter(|module| module.commonjs == commonjs)
    else {
        return Ok(None);
    };

    if let Some(map) = module.source_map {
        let map = oxc_sourcemap::SourceMap::from_json_string(map)
            .map_err(|error| Error::message(format!("{identity}: {error}")))?;

        SourceMaps::register(ctx, identity, map.into_owned())?;
    }

    Ok(Some(module.code.to_owned()))
}

/// Transform `text`, the TypeScript or JSX module at `path`, for `identity`. A JSX
/// runtime pragma in the file takes precedence over project configuration, which is
/// then not read at all.
#[cfg(feature = "typescript")]
fn transpile(
    resolution: &ModuleResolution,
    path: &str,
    identity: &str,
    analysis: ModuleAnalysis,
    text: &str,
    commonjs: bool,
) -> values::Result<tuki_transpiler::TranspiledSource> {
    use super::analysis::Transformation;
    use tuki_transpiler::SourceLanguage;

    let loading_error = |message: String| Error::message(format!("{path}: {message}"));
    let language = match analysis.transformation {
        Transformation::Jsx => SourceLanguage::Jsx,
        Transformation::TypeScriptJsx => SourceLanguage::Tsx,
        _ => SourceLanguage::TypeScript,
    };
    let jsx = match language {
        SourceLanguage::TypeScript => None,
        SourceLanguage::Jsx | SourceLanguage::Tsx => {
            Some(match tuki_transpiler::jsx_pragma_runtime(text) {
                Some(runtime) => super::jsx::pragma_options(runtime),
                None => resolution.project_jsx_options().map_err(loading_error)?,
            })
        }
    };
    let options = tuki_transpiler::TranspileOptions {
        language,
        jsx,
        commonjs,
        ..Default::default()
    };

    tuki_transpiler::transpile(text, identity, &options)
        .map_err(|error| loading_error(error.to_string()))
}

/// A module that `tuki compile` transformed ahead of time.
#[derive(Debug)]
pub struct CompiledModule {
    pub javascript: String,
    pub source_map: String,
    /// Whether the code runs in the CommonJS wrapper.
    pub commonjs: bool,
}

/// Transform the TypeScript or JSX module at `path` as loading it would, naming it
/// `identity` in the source map. JavaScript and other files need no transform and
/// return `None`.
#[cfg(feature = "typescript")]
pub(crate) fn compile_ahead(
    resolution: &ModuleResolution,
    path: &Path,
    identity: &str,
) -> Result<Option<CompiledModule>> {
    let host_identity: String = super::identity::file_url(path)?.into();
    let metadata = SourceMetadata {
        identity: &host_identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let analysis = analyze(resolution, &metadata)?;

    if !analysis.should_transpile() || analysis.validate().is_err() {
        return Ok(None);
    }

    let text = resolution.files().read_to_string(path)?;
    // JSX and TSX files are always ES modules, also when require() loads them.
    let commonjs = !matches!(analysis.media_type, MediaType::Jsx | MediaType::Tsx)
        && detect_format(&host_identity, analysis, &text) == ModuleFormat::CommonJs;
    let output = transpile(
        resolution,
        &path.to_string_lossy(),
        identity,
        analysis,
        &text,
        commonjs,
    )
    .map_err(|error| crate::error::TukiError::Exception(error.to_string()))?;

    Ok(Some(CompiledModule {
        javascript: output.javascript,
        source_map: output.source_map.to_json_string(),
        commonjs,
    }))
}

pub fn declare<'js>(ctx: Ctx<'js>, source: ModuleSource<'_>) -> values::Result<ModuleRecord<'js>> {
    declare_raw(ctx, source).map(|module| ModuleRecord::new(ctx, module))
}

fn declare_raw(ctx: Ctx<'_>, source: ModuleSource<'_>) -> values::Result<Gc<Module>> {
    let resolution = host::resolution(ctx)?;
    let analysis = analyze(&resolution, &source.metadata)?;

    declare_analyzed(ctx, source.metadata.identity, analysis, source.text)
}

pub(crate) fn declare_analyzed(
    ctx: Ctx<'_>,
    identity: &str,
    analysis: ModuleAnalysis,
    text: Cow<'_, str>,
) -> values::Result<Gc<Module>> {
    let resolution = host::resolution(ctx)?;

    analysis
        .validate()
        .map_err(|message| validation_error(identity, message))?;

    if analysis.media_type == MediaType::Json {
        return super::json::declare(ctx, identity, text.into_owned());
    }

    match detect_format(identity, analysis, &text) {
        ModuleFormat::CommonJs => {
            let javascript = javascript(ctx, identity, analysis, text, true)?;

            super::commonjs::declare(ctx, identity, javascript.into_owned())
        }
        _ => {
            let javascript = javascript(ctx, identity, analysis, text, false)?;
            let user_module = identity.starts_with("file:") || identity == "tuki:main";

            if user_module && syntax::needs_module_require(&javascript) {
                resolution.require_injected(identity);

                // Appending keeps every original line and column unchanged.
                let javascript = format!(
                    "{javascript}\nimport require from {};\n",
                    super::commonjs::REQUIRE_SPECIFIER_LITERAL
                );

                return declare_javascript(ctx, identity, &javascript);
            }

            declare_javascript(ctx, identity, &javascript)
        }
    }
}

/// How to compile a source that a module hook loaded in `format`. Without a format, the
/// identity decides, as it does for files.
pub(crate) fn hooked_analysis(
    resolution: &ModuleResolution,
    identity: &str,
    format: Option<&str>,
) -> std::result::Result<ModuleAnalysis, ResolutionError> {
    use super::analysis::Transformation;

    let (media_type, format, transformation) = match format {
        None => {
            let metadata = SourceMetadata {
                identity,
                origin: if identity.starts_with("file:") {
                    SourceOrigin::File
                } else {
                    SourceOrigin::Memory
                },
                content_type: None,
            };

            return analyze(resolution, &metadata);
        }
        Some("module") => (
            MediaType::JavaScript,
            ModuleFormat::Esm,
            Transformation::None,
        ),
        Some("commonjs") => (
            MediaType::JavaScript,
            ModuleFormat::CommonJs,
            Transformation::None,
        ),
        Some("json") => (MediaType::Json, ModuleFormat::Data, Transformation::None),
        Some("module-typescript") => (
            MediaType::TypeScript,
            ModuleFormat::Esm,
            Transformation::TypeScript,
        ),
        Some("commonjs-typescript") => (
            MediaType::TypeScript,
            ModuleFormat::CommonJs,
            Transformation::TypeScript,
        ),
        Some("typescript") => (
            MediaType::TypeScript,
            ModuleFormat::Ambiguous,
            Transformation::TypeScript,
        ),
        Some(format) => {
            return Err(ResolutionError::new(
                "ERR_UNKNOWN_MODULE_FORMAT",
                format!("Unknown module format: {format} for URL {identity}"),
            ));
        }
    };

    Ok(ModuleAnalysis {
        media_type,
        format,
        transformation,
    })
}

/// The format Node reports to module hooks for `identity`. `detect` reads JavaScript
/// and TypeScript files without a package type to decide, as ESM resolution does.
pub(crate) fn node_format(
    resolution: &ModuleResolution,
    identity: &str,
    detect: bool,
) -> values::Result<Option<&'static str>> {
    if resolution.registry.get(identity).is_some() {
        return Ok(Some("builtin"));
    }

    if super::webassembly::is_webassembly(resolution, identity) {
        return Ok(Some("wasm"));
    }

    if !identity.starts_with("file:") {
        return Ok(None);
    }

    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let mut analysis = analyze(resolution, &metadata)?;
    let detectable = matches!(
        analysis.media_type,
        MediaType::JavaScript | MediaType::TypeScript
    );

    if detect
        && detectable
        && analysis.format == ModuleFormat::Ambiguous
        && let Ok(path) = super::identity::file_path(identity)
        && let Ok(text) = resolution.files().read_to_string(&path)
    {
        analysis.format = detect_format(identity, analysis, &text);
    }

    Ok(match (analysis.media_type, analysis.format) {
        (MediaType::Json, _) => Some("json"),
        (MediaType::JavaScript, ModuleFormat::Esm) => Some("module"),
        (MediaType::JavaScript, ModuleFormat::CommonJs) => Some("commonjs"),
        (MediaType::TypeScript, ModuleFormat::Esm) => Some("module-typescript"),
        (MediaType::TypeScript, ModuleFormat::CommonJs) => Some("commonjs-typescript"),
        (MediaType::TypeScript, ModuleFormat::Ambiguous) => Some("typescript"),
        _ => None,
    })
}

/// The execution format of a filesystem entrypoint.
pub(crate) fn entry_format(resolution: &ModuleResolution, identity: &str) -> Result<ModuleFormat> {
    let metadata = SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    };
    let analysis = analyze(resolution, &metadata)?;

    if analysis.format != ModuleFormat::Ambiguous {
        return Ok(analysis.format);
    }

    let text = resolution
        .files()
        .read_to_string(&super::identity::file_path(identity)?)?;

    Ok(detect_format(identity, analysis, &text))
}

pub fn declare_builtin<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    javascript: &'static str,
    source_map: &'static str,
) -> values::Result<ModuleRecord<'js>> {
    SourceMaps::register_builtin(ctx, identity, source_map)?;

    declare_builtin_script(ctx, identity, javascript)
}

/// Declare an embedded JavaScript built-in that has no source map.
pub fn declare_builtin_script<'js>(
    ctx: Ctx<'js>,
    identity: &str,
    javascript: &'static str,
) -> values::Result<ModuleRecord<'js>> {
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

pub(crate) fn declare_javascript(
    ctx: Ctx<'_>,
    identity: &str,
    javascript: &str,
) -> values::Result<Gc<Module>> {
    SourceMaps::register_source(ctx, identity, javascript)?;
    SourceMaps::register_linked_map(ctx, identity, javascript)?;

    let code = SourceCode::create(utf16(identity), utf16(javascript));
    let module = SourceTextModule::parse(ctx.vm(), code, ctx.realm()?, identity)
        .map_err(|errors| super::evaluation::parse_error(identity, &errors))?;

    Ok(module.upcast())
}

pub(crate) fn validation_error(identity: &str, message: String) -> ResolutionError {
    ResolutionError::new(
        "ERR_UNKNOWN_FILE_EXTENSION",
        format!("{identity}: {message}"),
    )
}
