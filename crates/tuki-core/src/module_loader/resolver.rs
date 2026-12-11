use std::{
    cell::{OnceCell, RefCell},
    collections::HashMap,
    path::{Path, PathBuf},
    rc::{Rc, Weak},
};

use oxc_resolver::{ResolveError, ResolveOptions, Resolver as PackageResolver};
use rquickjs::{
    Ctx, Error, Exception, Function, JsLifetime, Module, Result,
    loader::{ImportAttributes, Resolver},
};

use super::{
    analysis::{MediaType, PackageType},
    identity,
};
use crate::extension::Registry;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolveMode {
    Import,
    Require,
}

#[derive(Debug, thiserror::Error)]
#[error("{code}: {message}")]
pub struct ResolutionError {
    pub code: &'static str,
    pub message: String,
}

impl ResolutionError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// Throw an `Error` with a Node-style message and a `code` property.
    pub(crate) fn throw_plain(&self, ctx: &Ctx<'_>) -> Error {
        let exception = match Exception::from_message(ctx.clone(), &self.message) {
            Ok(exception) => exception,
            Err(error) => return error,
        };

        if let Err(error) = exception.as_object().set("code", self.code) {
            return error;
        }

        ctx.throw(exception.into_value())
    }

    pub(crate) fn throw(&self, ctx: &Ctx<'_>) -> Error {
        let exception = if self.code.starts_with("ERR_IMPORT_ATTRIBUTE")
            || matches!(
                self.code,
                "ERR_PACKAGE_IMPORT_NOT_DEFINED"
                    | "ERR_INVALID_MODULE_SPECIFIER"
                    | "ERR_INVALID_FILE_URL_PATH"
            ) {
            Exception::throw_type(ctx, "Module resolution failed");

            ctx.catch()
        } else {
            match Exception::from_message(ctx.clone(), &self.to_string()) {
                Ok(exception) => exception.into_value(),
                Err(error) => return error,
            }
        };
        let Some(object) = exception.as_object() else {
            return ctx.throw(exception);
        };

        if let Err(error) = object
            .set("code", self.code)
            .and_then(|_| object.set("message", self.to_string()))
        {
            return error;
        }

        ctx.throw(exception)
    }
}

type ResolveResult<T> = std::result::Result<T, ResolutionError>;

struct PackageResolvers {
    import: PackageResolver,
    require: PackageResolver,
    require_exact: PackageResolver,
    import_exact: PackageResolver,
}

impl PackageResolvers {
    fn new() -> Self {
        let options = |mode| ResolveOptions {
            condition_names: vec![
                "node".into(),
                match mode {
                    ResolveMode::Import => "import".into(),
                    ResolveMode::Require => "require".into(),
                },
                "module-sync".into(),
                "node-addons".into(),
            ],
            fully_specified: mode == ResolveMode::Import,
            node_path: mode == ResolveMode::Require,
            builtin_modules: true,
            ..ResolveOptions::default()
        };
        let import = PackageResolver::new(options(ResolveMode::Import));
        let require = import.clone_with_options(options(ResolveMode::Require));

        let exact_options = |mode| {
            let mut options = options(mode);

            options.fully_specified = true;
            options.extensions.clear();
            options.main_files.clear();
            options.main_fields.clear();

            options
        };
        let require_exact = import.clone_with_options(exact_options(ResolveMode::Require));
        let import_exact = import.clone_with_options(exact_options(ResolveMode::Import));

        Self {
            import,
            require,
            require_exact,
            import_exact,
        }
    }
}

pub(crate) struct ModuleResolution {
    pub registry: Rc<Registry>,
    packages: bool,
    resolvers: OnceCell<PackageResolvers>,
    scopes: RefCell<HashMap<PathBuf, std::result::Result<Option<PackageType>, String>>>,
    pub json_sources: RefCell<HashMap<String, String>>,
    pub evaluation: super::evaluation::Evaluation,
    pub commonjs: super::commonjs::CommonJs,
    cwd: PathBuf,
}

struct ResolutionHandle(Weak<ModuleResolution>);

// SAFETY: This handle owns only a weak Rust reference and has no context-bound values.
unsafe impl<'js> JsLifetime<'js> for ResolutionHandle {
    type Changed<'to> = Self;
}

impl ModuleResolution {
    pub fn new(registry: Rc<Registry>, packages: bool) -> std::io::Result<Self> {
        Ok(Self {
            registry,
            packages,
            resolvers: OnceCell::new(),
            scopes: RefCell::new(HashMap::new()),
            json_sources: RefCell::new(HashMap::new()),
            evaluation: Default::default(),
            commonjs: Default::default(),
            cwd: std::env::current_dir()?,
        })
    }

    /// Release retained JavaScript values before the QuickJS runtime is destroyed.
    pub fn release(&self) {
        self.evaluation.release();
        self.commonjs.release();
    }

    /// Whether `name` is a registered built-in name or alias, without checking access.
    pub(crate) fn is_builtin(&self, name: &str) -> bool {
        self.registry.resolve("", name).is_some()
    }

    pub fn require_injected(&self, identity: &str) {
        self.commonjs.inject(identity);
    }

    pub fn install(self: &Rc<Self>, ctx: &Ctx<'_>) -> Result<()> {
        ctx.store_userdata(ResolutionHandle(Rc::downgrade(self)))?;

        Ok(())
    }

    pub fn state(ctx: &Ctx<'_>) -> Result<Rc<Self>> {
        ctx.userdata::<ResolutionHandle>()
            .and_then(|handle| handle.0.upgrade())
            .ok_or_else(|| Exception::throw_message(ctx, "Module resolver is unavailable"))
    }

    pub fn resolve(
        &self,
        base: &str,
        name: &str,
        mode: ResolveMode,
        metadata: bool,
    ) -> ResolveResult<String> {
        let error = |code, message: String| {
            ResolutionError::new(
                code,
                format!("{message} (requested {name:?} from {base:?})"),
            )
        };

        // Runtime-owned probes load core modules. User code cannot obtain these names.
        if base.starts_with(super::evaluation::INTERNAL_PROBE_PREFIX)
            && let Some(module) = self.registry.get(name)
        {
            return Ok(module.name.to_owned());
        }

        if let Some(result) = self.registry.resolve(base, name) {
            return result
                .map(str::to_owned)
                .map_err(|cause| error("ERR_ACCESS_DENIED", cause.to_string()));
        }

        if name.starts_with("node:") || name.starts_with("tuki:") {
            return Err(error(
                "ERR_UNKNOWN_BUILTIN_MODULE",
                "Unknown reserved module".into(),
            ));
        }

        if name.is_empty() || name.contains('\0') {
            return Err(error(
                "ERR_INVALID_MODULE_SPECIFIER",
                "Invalid module specifier".into(),
            ));
        }

        let is_path = matches!(name, "." | "..")
            || name.starts_with("./")
            || name.starts_with("../")
            || name.starts_with('/')
            || Path::new(name).is_absolute();

        if mode == ResolveMode::Import && (is_path || identity::is_file_url(name)) {
            let url = if identity::is_file_url(name) {
                identity::parse_file_url(name)
            } else {
                if Path::new(name).is_absolute() && !name.starts_with('/') {
                    identity::file_url(Path::new(name))
                } else {
                    let parent = if base.starts_with("file:") {
                        identity::parse_file_url(base)
                    } else {
                        if base != "tuki:main" {
                            return Err(error(
                                "ERR_UNSUPPORTED_RESOLVE_REQUEST",
                                "Relative resolution requires a filesystem origin".into(),
                            ));
                        }

                        identity::file_url(&self.cwd.join("__entry__.js"))
                    };

                    parent.and_then(|parent| parent.join(name).map_err(std::io::Error::other))
                }
            }
            .map_err(|cause| error("ERR_INVALID_MODULE_SPECIFIER", cause.to_string()))?;
            let path = identity::file_path(url.as_str())
                .map_err(|cause| error("ERR_INVALID_FILE_URL_PATH", cause.to_string()))?;

            if !metadata && path.is_dir() {
                return Err(error(
                    "ERR_UNSUPPORTED_DIR_IMPORT",
                    format!("Directory import: {}", path.display()),
                ));
            }

            return identity::canonical_url(url, !metadata)
                .map_err(|cause| error("ERR_MODULE_NOT_FOUND", cause.to_string()));
        }

        // URL schemes do not fall through to package resolution. Windows absolute paths
        // are handled as filesystem paths rather than drive-letter URL schemes.
        if !is_path && url::Url::parse(name).is_ok() {
            return Err(error(
                "ERR_UNSUPPORTED_ESM_URL_SCHEME",
                "Unsupported module URL scheme".into(),
            ));
        }

        if !self.packages && !is_path && !identity::is_file_url(name) {
            return Err(error(
                "ERR_MODULE_NOT_FOUND",
                "Package resolution is disabled".into(),
            ));
        }

        let has_suffix = name.char_indices().any(|(index, character)| {
            matches!(character, '?' | '#') && !(index == 0 && name.starts_with('#'))
        });

        if has_suffix && name.starts_with('#') {
            return Err(error(
                "ERR_PACKAGE_IMPORT_NOT_DEFINED",
                "Package import suffixes are not supported".into(),
            ));
        }
        if has_suffix && mode == ResolveMode::Require {
            return Err(error(
                "MODULE_NOT_FOUND",
                "Require requests do not use URL suffixes".into(),
            ));
        }
        let package_name = name
            .match_indices('/')
            .nth(usize::from(name.starts_with('@')))
            .map_or(name, |(end, _)| &name[..end]);

        if !name.starts_with('#') && package_name.contains(['?', '#']) {
            return Err(error(
                "ERR_MODULE_NOT_FOUND",
                "Cannot find package with a URL suffix in its name".into(),
            ));
        }

        validate_package_specifier(name)
            .map_err(|message| error("ERR_INVALID_MODULE_SPECIFIER", message))?;
        let parent = if base.starts_with("file:") {
            identity::file_path(base)
                .map_err(|cause| error("ERR_INVALID_FILE_URL_PATH", cause.to_string()))?
        } else {
            self.cwd.join("__entry__.js")
        };
        let directory = parent.parent().unwrap_or(&self.cwd);
        let resolvers = self.resolvers.get_or_init(PackageResolvers::new);
        let resolver = match mode {
            ResolveMode::Import => &resolvers.import,
            ResolveMode::Require => &resolvers.require,
        };
        let resolved = match resolver.resolve(directory, name) {
            Ok(resolved) => resolved,
            Err(ResolveError::Builtin {
                resolved,
                is_runtime_module,
            }) => {
                let target = if is_runtime_module {
                    resolved.as_str()
                } else {
                    resolved.strip_prefix("node:").unwrap_or(&resolved)
                };

                if self.registry.resolve(base, target).is_none() {
                    return Err(error(
                        "ERR_UNKNOWN_BUILTIN_MODULE",
                        "Unknown or namespace-only built-in".into(),
                    ));
                }

                return self
                    .resolve(base, target, mode, metadata)
                    .map_err(|cause| error(cause.code, cause.message));
            }
            Err(cause) => return Err(error(resolve_error_code(&cause, mode), cause.to_string())),
        };
        // Oxc permits legacy entrypoint searching at bare package roots, including
        // roots with exports. Package map targets must use exact files in both modes.
        let package_map = name.starts_with('#')
            || (!is_path
                && resolved
                    .package_json()
                    .is_some_and(|package| package.exports().is_some()));
        if package_map && has_suffix {
            return Err(error(
                "ERR_PACKAGE_PATH_NOT_EXPORTED",
                "Package export keys do not ignore URL suffixes".into(),
            ));
        }
        let resolved = if package_map {
            let exact = match mode {
                ResolveMode::Import => &resolvers.import_exact,
                ResolveMode::Require => &resolvers.require_exact,
            };

            exact
                .resolve(directory, name)
                .map_err(|cause| error(resolve_error_code(&cause, mode), cause.to_string()))?
        } else {
            resolved
        };
        let mut url = identity::file_url(resolved.path())
            .map_err(|cause| error("ERR_INVALID_FILE_URL_PATH", cause.to_string()))?;

        if let Some(query) = resolved.query() {
            url.set_query(Some(&query[1..]));
        }
        if let Some(fragment) = resolved.fragment() {
            url.set_fragment(Some(&fragment[1..]));
        }

        // Oxc already resolves symlinks and caches the real path. Canonicalizing
        // again would repeat filesystem work on every import.meta.resolve call.
        Ok(url.into())
    }

    pub fn package_type(&self, path: &Path) -> ResolveResult<Option<PackageType>> {
        let directory = path.parent().unwrap_or(&self.cwd);

        self.scope(directory)
            .map_err(|message| ResolutionError::new("ERR_INVALID_PACKAGE_CONFIG", message))
    }

    fn scope(&self, directory: &Path) -> std::result::Result<Option<PackageType>, String> {
        if directory
            .file_name()
            .is_some_and(|name| name == "node_modules")
        {
            return Ok(None);
        }
        if let Some(cached) = self.scopes.borrow().get(directory) {
            return cached.clone();
        }

        let config = directory.join("package.json");
        let result = match std::fs::read_to_string(&config) {
            Ok(text) => {
                serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}'))
                    .map(
                        |value| match value.get("type").and_then(serde_json::Value::as_str) {
                            Some("module") => Some(PackageType::Module),
                            Some("commonjs") => Some(PackageType::CommonJs),
                            _ => None,
                        },
                    )
                    .map_err(|cause| format!("{}: {cause}", config.display()))
            }
            Err(cause) if cause.kind() == std::io::ErrorKind::NotFound => directory
                .parent()
                .map_or(Ok(None), |parent| self.scope(parent)),
            Err(cause) => Err(format!("{}: {cause}", config.display())),
        };

        self.scopes
            .borrow_mut()
            .insert(directory.into(), result.clone());

        result
    }

    pub fn install_meta<'js>(
        self: &Rc<Self>,
        ctx: &Ctx<'js>,
        module: &Module<'js>,
        identity: &str,
    ) -> Result<()> {
        let meta = module.meta()?;
        let resolver = Rc::downgrade(self);
        let base = identity.to_owned();
        let resolve = Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, name: String| -> Result<String> {
                let state = resolver.upgrade().ok_or_else(|| {
                    Exception::throw_message(&ctx, "Module resolver is unavailable")
                })?;

                state
                    .resolve(&base, &name, ResolveMode::Import, true)
                    .map_err(|error| error.throw(&ctx))
            },
        )?;

        // Node only defines the path properties for file modules.
        if identity::is_file_url(identity)
            && let Ok(filename) = identity::file_path(identity)
        {
            if let Some(dirname) = filename.parent() {
                meta.set("dirname", dirname.to_string_lossy().as_ref())?;
            }

            meta.set("filename", filename.to_string_lossy().as_ref())?;
        }

        meta.set("url", identity)?;
        meta.set("resolve", resolve)
    }
}

pub(crate) fn validate_attributes(
    ctx: &Ctx<'_>,
    identity: &str,
    attributes: Option<&ImportAttributes<'_>>,
) -> Result<()> {
    let mut kind = None;

    if let Some(attributes) = attributes {
        for key in attributes.keys() {
            let key = key?;

            if key != "type" {
                return Err(ResolutionError::new(
                    "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
                    format!("Unsupported import attribute {key:?} for {identity}"),
                )
                .throw(ctx));
            }
        }
        kind = attributes.get_type()?;
    }

    let path = identity.split(['?', '#']).next().unwrap_or(identity);
    let json = identity.starts_with("file:") && MediaType::from_path(path) == MediaType::Json;
    let error = match kind.as_deref() {
        None if json => Some((
            "ERR_IMPORT_ATTRIBUTE_MISSING",
            "JSON modules require type: 'json'",
        )),
        Some("json") if !json => Some((
            "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE",
            "type: 'json' requires a JSON module",
        )),
        Some(kind) if kind != "json" => Some((
            "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
            "Unsupported import attribute type",
        )),
        _ => None,
    };

    match error {
        Some((code, message)) => {
            Err(ResolutionError::new(code, format!("{identity}: {message}")).throw(ctx))
        }
        None => Ok(()),
    }
}

fn validate_package_specifier(name: &str) -> std::result::Result<(), String> {
    if name.starts_with('#') {
        if name == "#" || name.starts_with("#/") {
            return Err("Invalid package import specifier".into());
        }
        return Ok(());
    }
    if matches!(name, "." | "..")
        || name.starts_with("./")
        || name.starts_with("../")
        || Path::new(name).is_absolute()
    {
        return Ok(());
    }
    let mut parts = name.split('/');
    let package = parts.next().unwrap_or_default();

    if package.is_empty()
        || package.starts_with('.')
        || name.contains('\\')
        || package.contains('%')
        || (package.starts_with('@') && parts.next().is_none_or(str::is_empty))
    {
        return Err("Invalid package name".into());
    }

    Ok(())
}

fn resolve_error_code(error: &ResolveError, mode: ResolveMode) -> &'static str {
    match error {
        ResolveError::PackagePathNotExported { .. } => "ERR_PACKAGE_PATH_NOT_EXPORTED",
        ResolveError::PackageImportNotDefined(..) => "ERR_PACKAGE_IMPORT_NOT_DEFINED",
        ResolveError::Json(_)
        | ResolveError::InvalidPackageConfig(_)
        | ResolveError::InvalidPackageConfigDefault(_)
        | ResolveError::InvalidPackageConfigDirectory(_) => "ERR_INVALID_PACKAGE_CONFIG",
        ResolveError::InvalidPackageTarget(..) => "ERR_INVALID_PACKAGE_TARGET",
        ResolveError::InvalidModuleSpecifier(..) | ResolveError::Specifier(_) => {
            "ERR_INVALID_MODULE_SPECIFIER"
        }
        _ if mode == ResolveMode::Require => "MODULE_NOT_FOUND",
        _ => "ERR_MODULE_NOT_FOUND",
    }
}

pub struct ModuleResolver(pub(crate) Rc<ModuleResolution>);

impl Resolver for ModuleResolver {
    fn resolve<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        attributes: Option<ImportAttributes<'js>>,
    ) -> Result<String> {
        if name == super::commonjs::REQUIRE_SPECIFIER && self.0.commonjs.is_injected(base) {
            return Ok(format!("{}{base}", super::commonjs::REQUIRE_PREFIX));
        }

        if name == super::lazy::LAZY_SPECIFIER
            && let Some(provider) = super::lazy::resolve(&self.0, base)
        {
            return Ok(provider);
        }

        let identity = self
            .0
            .resolve(base, name, ResolveMode::Import, false)
            .map_err(|error| error.throw(ctx))?;

        // Normalization runs even for cached modules. Validate before QuickJS cache lookup.
        validate_attributes(ctx, &identity, attributes.as_ref())?;

        // QuickJS resolves each static import once, when the importing module loads.
        if let (Some(importer), Some(target)) =
            (self.0.registry.get(base), self.0.registry.get(&identity))
        {
            self.0
                .evaluation
                .record_builtin_import(importer.name, target.name);
        }

        Ok(identity)
    }
}
