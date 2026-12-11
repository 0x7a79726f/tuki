use std::{borrow::Cow, fs, path::Path};

use rquickjs::{Ctx, Module, module::Declared};

use super::{
    analysis::{MediaType, ModuleAnalysis, ModuleFormat},
    resolver::{ModuleResolution, ResolutionError},
    source_map::SourceMaps,
    syntax::{self, Language, ModuleFacts},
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

/// Apply the nearest package type to `.js` and `.ts` files.
pub(crate) fn analyze(
    resolution: &ModuleResolution,
    metadata: &SourceMetadata<'_>,
) -> std::result::Result<ModuleAnalysis, ResolutionError> {
    let identity = metadata.identity;
    let analysis = metadata.analyze();
    let extension = identity
        .split(['?', '#'])
        .next()
        .unwrap_or(identity)
        .rsplit('.')
        .next()
        .unwrap_or_default();

    if !identity.starts_with("file:")
        || !(extension.eq_ignore_ascii_case("js") || extension.eq_ignore_ascii_case("ts"))
    {
        return Ok(analysis);
    }

    let path = super::identity::file_path(identity)
        .map_err(|error| ResolutionError::new("ERR_INVALID_FILE_URL_PATH", error.to_string()))?;
    let package_type = resolution.package_type(&path)?;

    Ok(analysis.with_package_type(&path, package_type))
}

/// Decide between ESM and CommonJS for sources without an explicit format.
///
/// Import or export syntax, `import.meta`, and top-level await select ESM. Otherwise
/// dependencies under `node_modules` are CommonJS, following Node. Other files are
/// CommonJS only when they refer to a CommonJS wrapper variable or use TypeScript
/// CommonJS syntax. Plain scripts stay standalone ES modules.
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

    if dependency || syntax.wrapper_reference {
        ModuleFormat::CommonJs
    } else {
        ModuleFormat::Esm
    }
}

/// Run the TypeScript transform when the media type requires it.
pub(crate) fn javascript<'a>(
    ctx: &Ctx<'_>,
    identity: &str,
    analysis: ModuleAnalysis,
    text: Cow<'a, str>,
    commonjs: bool,
) -> rquickjs::Result<Cow<'a, str>> {
    if !analysis.should_transpile() {
        return Ok(text);
    }

    let loading_error = |message: String| {
        rquickjs::Exception::throw_message(ctx, &format!("{identity}: {message}"))
    };

    #[cfg(feature = "typescript")]
    {
        let options = tuki_transpiler::TranspileOptions {
            commonjs,
            ..Default::default()
        };
        let output = tuki_transpiler::transpile(&text, identity, &options)
            .map_err(|error| loading_error(error.to_string()))?;

        SourceMaps::register(ctx, identity, output.source_map, &output.javascript)?;

        Ok(Cow::Owned(output.javascript))
    }

    #[cfg(not(feature = "typescript"))]
    {
        let _ = (text, commonjs);

        Err(loading_error(
            "Runtime TypeScript support is disabled; rebuild with the typescript feature".into(),
        ))
    }
}

pub fn declare<'js>(
    ctx: &Ctx<'js>,
    source: ModuleSource<'_>,
) -> rquickjs::Result<Module<'js, Declared>> {
    let identity = source.metadata.identity;
    let resolution = ModuleResolution::state(ctx)?;
    let analysis = analyze(&resolution, &source.metadata).map_err(|error| error.throw(ctx))?;

    analysis
        .validate()
        .map_err(|message| validation_error(identity, message).throw(ctx))?;

    if source.metadata.origin == SourceOrigin::Embedded {
        resolution.evaluation.record_builtin_load(identity);
    } else {
        resolution.evaluation.record_load(identity);
    }

    if analysis.media_type == MediaType::Json {
        return super::json::declare(ctx, identity, source.text.into_owned());
    }

    match detect_format(identity, analysis, &source.text) {
        ModuleFormat::CommonJs => {
            let javascript = javascript(ctx, identity, analysis, source.text, true)?;

            super::commonjs::declare(ctx, identity, javascript.into_owned())
        }
        _ => {
            let javascript = javascript(ctx, identity, analysis, source.text, false)?;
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

    let text = fs::read_to_string(super::identity::file_path(identity)?)?;

    Ok(detect_format(identity, analysis, &text))
}

/// Static facts for synchronous `require()` checks. Returns `None` for non-ESM sources.
pub(crate) fn module_facts(resolution: &ModuleResolution, identity: &str) -> Option<ModuleFacts> {
    let source = load_file(identity).ok()?;
    let analysis = analyze(resolution, &source.metadata).ok()?;

    if analysis.media_type == MediaType::Json
        || detect_format(identity, analysis, &source.text) != ModuleFormat::Esm
    {
        return None;
    }

    let language = if analysis.media_type == MediaType::TypeScript {
        Language::TypeScript
    } else {
        Language::JavaScript
    };

    syntax::module_facts(&source.text, language)
}

pub fn declare_builtin<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: &'static str,
    source_map: &'static str,
) -> rquickjs::Result<Module<'js, Declared>> {
    SourceMaps::register_builtin(ctx, identity, source_map, javascript)?;

    declare_builtin_script(ctx, identity, javascript)
}

/// Declare an embedded JavaScript built-in that has no source map.
pub fn declare_builtin_script<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: &'static str,
) -> rquickjs::Result<Module<'js, Declared>> {
    // Lazy loading parses this text for its graph checks only when it is needed.
    ModuleResolution::state(ctx)?
        .evaluation
        .record_builtin_source(identity, javascript);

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
    super::evaluation::import_module(ctx, identity, identity)?.finish::<()>()
}

fn declare_javascript<'js>(
    ctx: &Ctx<'js>,
    identity: &str,
    javascript: &str,
) -> rquickjs::Result<Module<'js, Declared>> {
    let module = Module::declare(ctx.clone(), identity, javascript)?;

    ModuleResolution::state(ctx)?.install_meta(ctx, &module, identity)?;

    Ok(module)
}

pub(crate) fn validation_error(identity: &str, message: String) -> ResolutionError {
    ResolutionError::new(
        "ERR_UNKNOWN_FILE_EXTENSION",
        format!("{identity}: {message}"),
    )
}
