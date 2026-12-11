use crate::module_loader::{
    analysis::ModuleFormat,
    builtins::BUILTIN_MODULES,
    commonjs,
    evaluation::{self, RootOutcome},
    source::{self, ModuleSource, SourceMetadata, SourceOrigin},
    source_map::SourceMaps,
};
use crate::{
    error::TukiError,
    module_loader::{loader::ModuleLoader, resolver::ModuleResolver},
};
use crate::{
    extension::{Extension, Registry},
    state::State,
};
use rquickjs::{CatchResultExt, Context, Persistent, Promise, Runtime};
use std::{borrow::Cow, rc::Rc};

use super::event_loop::{EntryKind, EventLoop};

use crate::types::Result;

pub struct Tuki {
    _state: Rc<State>,
    resolution: Rc<crate::module_loader::resolver::ModuleResolution>,
    _source_maps: SourceMaps,
    event_loop: EventLoop,
    runtime: Runtime,
    context: Context,
}

impl Tuki {
    pub fn builder() -> RuntimeBuilder {
        RuntimeBuilder::default()
    }

    pub fn new() -> Result<Self> {
        Self::builder().build()
    }

    fn construct(
        extensions: Vec<Extension>,
        initial_state: State,
        package_resolution: bool,
    ) -> Result<Self> {
        let core = Extension {
            modules: BUILTIN_MODULES,
            bootstrap: &["tuki:core/bootstrap"],
            ..Extension::new("core")
        };
        let registry = Rc::new(Registry::new(core, extensions)?);
        let runtime = Runtime::new()?;
        let context = Context::full(&runtime)?;
        let resolution = Rc::new(crate::module_loader::resolver::ModuleResolution::new(
            registry.clone(),
            package_resolution,
        )?);
        let resolver = ModuleResolver(resolution.clone());
        let loader = ModuleLoader(resolution.clone());
        let event_loop = EventLoop::new();
        let source_maps = SourceMaps::default();
        let state = Rc::new(initial_state);

        runtime.set_loader(resolver, loader);
        event_loop.install_rejection_tracker(&runtime);

        context.with(|ctx| -> crate::types::Result<()> {
            let result = (|| -> rquickjs::Result<()> {
                state.install(&ctx)?;
                resolution.install(&ctx)?;
                source_maps.install(&ctx)?;
                event_loop.install(&ctx)?;
                evaluation::install_dynamic_import(&ctx);

                for extension in &registry.extensions {
                    if let Some(initialize) = extension.initialize {
                        initialize(&ctx)?;
                    }

                    for bootstrap in extension.bootstrap {
                        source::evaluate_bootstrap(&ctx, bootstrap)?;
                    }
                }

                Ok(())
            })();

            result
                .catch(&ctx)
                .map_err(|err| TukiError::Exception(err.to_string()))?;

            Ok(())
        })?;

        Ok(Self {
            _state: state,
            resolution,
            _source_maps: source_maps,
            runtime,
            context,
            event_loop,
        })
    }

    /// Resolve without loading or evaluating a module. Referrers use canonical module identities.
    pub fn resolve_module(
        &self,
        referrer: &str,
        specifier: &str,
        mode: crate::module_loader::resolver::ResolveMode,
    ) -> std::result::Result<String, crate::module_loader::resolver::ResolutionError> {
        self.resolution.resolve(referrer, specifier, mode, true)
    }

    /// Whether this runtime has compiled the JavaScript built-in `name`. Tests use it to
    /// check that lazily loaded modules stay unloaded. It is not a stable interface.
    #[doc(hidden)]
    pub fn builtin_declared(&self, name: &str) -> bool {
        self.resolution.evaluation.builtin_declared(name)
    }

    pub fn run_gc(&self) {
        self.runtime.run_gc();
    }

    pub async fn execute_main_module(&mut self, path: &str) -> Result<()> {
        let identity = self
            .resolution
            .resolve(
                "tuki:main",
                &source::canonical_source_identity(path)?,
                crate::module_loader::resolver::ResolveMode::Import,
                false,
            )
            .map_err(TukiError::from)?;
        let format = source::entry_format(&self.resolution, &identity)?;
        let entry = if format == ModuleFormat::CommonJs {
            EntryKind::Script
        } else {
            EntryKind::Module
        };
        let evaluation = self
            .context
            .with(|ctx| -> Result<Persistent<Promise<'static>>> {
                if format == ModuleFormat::CommonJs {
                    commonjs::run_main(&ctx, &identity).catch(&ctx)?;

                    let (promise, resolve, _) = Promise::new(&ctx)?;

                    resolve.call::<_, ()>(())?;

                    return Ok(Persistent::save(&ctx, promise));
                }

                let promise =
                    evaluation::import_module(&ctx, "tuki:main", &identity).catch(&ctx)?;

                Ok(Persistent::save(&ctx, promise))
            });

        self.run_evaluation(evaluation, entry).await
    }

    pub async fn execute_main(&mut self, code: &str, path: Option<&str>) -> Result<()> {
        // Built-in names are trusted by the resolver, including for cached modules.
        if path.is_some_and(|path| path.starts_with("tuki:") || path.starts_with("node:")) {
            return Err(TukiError::Exception(
                "Reserved entrypoint module name".into(),
            ));
        }

        let identity = path.map(source::canonical_source_identity).transpose()?;

        self.execute_source(ModuleSource {
            metadata: SourceMetadata {
                identity: identity.as_deref().unwrap_or("tuki:main"),
                origin: SourceOrigin::Memory,
                content_type: None,
            },
            text: Cow::Borrowed(code),
        })
        .await
    }

    async fn execute_source(&mut self, source: ModuleSource<'_>) -> Result<()> {
        let evaluation = self
            .context
            .with(|ctx| -> Result<Persistent<Promise<'static>>> {
                let roots = &self.resolution.evaluation;

                roots.begin(false);

                let evaluated = source::declare(&ctx, source)
                    .and_then(|module| module.eval())
                    .catch(&ctx);
                let (_, promise) = match evaluated {
                    Ok(evaluated) => evaluated,
                    Err(error) => {
                        roots.end(RootOutcome::Failed);

                        return Err(error.into());
                    }
                };

                roots.end(RootOutcome::Evaluated(&promise));

                Ok(Persistent::save(&ctx, promise))
            });

        self.run_evaluation(evaluation, EntryKind::Module).await
    }

    async fn run_evaluation(
        &mut self,
        evaluation: Result<Persistent<Promise<'static>>>,
        entry: EntryKind,
    ) -> Result<()> {
        let result = match evaluation {
            Ok(evaluation) => {
                self.event_loop
                    .run_entry(&self.context, evaluation, entry)
                    .await
            }
            // A synchronous entrypoint can request an exit before the loop starts.
            Err(err) => match self.event_loop.take_exit() {
                Some(code) => Err(TukiError::Exit(code)),
                None => Err(err),
            },
        };

        if result.is_err() {
            self.event_loop.cancel_all();
        }

        result
    }

    /// The exit code JavaScript set for normal completion, such as `process.exitCode`.
    /// An explicit exit request is reported as [`TukiError::Exit`] instead.
    pub fn exit_code(&self) -> Option<i32> {
        self.event_loop.exit_code()
    }
}

impl Drop for Tuki {
    fn drop(&mut self) {
        // The loader keeps this state alive until the runtime itself is destroyed.
        self.resolution.release();
    }
}

#[derive(Default)]
pub struct RuntimeBuilder {
    extensions: Vec<Extension>,
    state: State,
    package_resolution: bool,
}

impl RuntimeBuilder {
    /// Enable bare package and package-import resolution for this instance.
    /// Relative imports remain available. This is not a filesystem sandbox.
    pub fn package_resolution(mut self, enabled: bool) -> Self {
        self.package_resolution = enabled;

        self
    }

    pub fn extension(mut self, extension: Extension) -> Self {
        self.extensions.push(extension);

        self
    }

    pub fn state<T: 'static>(mut self, value: T) -> Self {
        self.state.insert_initial(value);

        self
    }

    pub fn build(self) -> Result<Tuki> {
        Tuki::construct(self.extensions, self.state, self.package_resolution)
    }
}
