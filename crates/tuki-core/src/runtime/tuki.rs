use std::{borrow::Cow, rc::Rc, sync::{Arc, Mutex}};

use super::{
    engine::Engine,
    event_loop::{self, EntryKind, EventLoop},
    host::{HostState, Services},
};
use crate::{
    error::TukiError,
    extension::{Extension, Registry},
    module_loader::{
        analysis::ModuleFormat,
        builtins::BUILTIN_MODULES,
        commonjs,
        evaluation::{self, SyncLoad},
        loader,
        resolver::{ModuleResolution, ResolutionError, ResolveMode},
        source::{self, ModuleSource, SourceMetadata, SourceOrigin},
        source_map::{self, SourceMapState},
    },
    state::State,
    types::Result,
    values::{self, Ctx, Persistent, Promise},
};

/// A revocable cross-thread interrupt capability. It never grants access to JS values.
#[derive(Clone)]
pub struct InterruptHandle(Arc<Mutex<Option<usize>>>);

impl InterruptHandle {
    pub fn request(&self) {
        let slot = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(address) = *slot {
            // SAFETY: Tuki revokes the slot under this same lock before destroying
            // the VM. LibJS explicitly permits request_interrupt on other threads.
            unsafe { (&*(address as *const libjs_rust::api::Vm)).request_interrupt() };
        }
    }
}

pub struct Tuki {
    // Rust services drop before the engine. Drop releases every JavaScript value they or
    // the host state retain while the VM still exists.
    state: Rc<State>,
    resolution: Rc<ModuleResolution>,
    _source_maps: Rc<SourceMapState>,
    event_loop: EventLoop,
    engine: Engine,
    interrupt: InterruptHandle,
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
        let engine = Engine::new()?;
        let resolution = Rc::new(ModuleResolution::new(registry, package_resolution)?);
        let event_loop = EventLoop::new();
        let source_maps = source_map::new_state();
        let state = Rc::new(initial_state);

        HostState::set_services(
            engine.vm(),
            Services {
                event_loop: Rc::downgrade(event_loop.state()),
                state: Rc::downgrade(&state),
                resolution: Rc::downgrade(&resolution),
                source_maps: Rc::downgrade(&source_maps),
            },
        )
        .map_err(|error| TukiError::Engine(error.to_string()))?;
        loader::install(engine.vm());

        // From here on, Drop releases whatever a failed initialization retained.
        let interrupt = InterruptHandle(Arc::new(Mutex::new(Some(engine.vm() as *const _ as usize))));
        let runtime = Self {
            state,
            resolution,
            _source_maps: source_maps,
            event_loop,
            engine,
            interrupt,
        };

        runtime.initialize()?;

        Ok(runtime)
    }

    fn initialize(&self) -> Result<()> {
        self.engine.with(|ctx| {
            let result = (|| -> values::Result<()> {
                for extension in &self.resolution.registry.extensions {
                    if let Some(initialize) = extension.initialize {
                        initialize(ctx)?;
                    }

                    for bootstrap in extension.bootstrap {
                        evaluation::evaluate_sync(ctx, bootstrap, SyncLoad::Internal)?;
                    }
                }

                Ok(())
            })();

            result.map_err(|error| event_loop::exception(ctx, error))?;

            // Promise jobs queued by bootstrap code run before any user code.
            EventLoop::drain_jobs(ctx)
        })
    }

    /// Resolve without loading or evaluating a module. Referrers use canonical module identities.
    pub fn resolve_module(
        &self,
        referrer: &str,
        specifier: &str,
        mode: ResolveMode,
    ) -> std::result::Result<String, ResolutionError> {
        self.resolution.resolve(referrer, specifier, mode, true)
    }

    /// Whether this runtime has compiled the JavaScript built-in `name`. Tests use it to
    /// check that lazily loaded modules stay unloaded. It is not a stable interface.
    #[doc(hidden)]
    pub fn builtin_declared(&self, name: &str) -> bool {
        loader::is_declared(self.engine.vm(), name)
    }

    /// Run a full garbage collection.
    pub fn run_gc(&self) {
        self.engine.collect_garbage();
    }

    pub async fn execute_main_module(&mut self, path: &str) -> Result<()> {
        self.ensure_usable()?;

        let identity = self
            .resolution
            .resolve(
                "tuki:main",
                &source::canonical_source_identity(path)?,
                ResolveMode::Import,
                false,
            )
            .map_err(TukiError::from)?;
        let format = source::entry_format(&self.resolution, &identity)?;
        let entry = if format == ModuleFormat::CommonJs {
            EntryKind::Script
        } else {
            EntryKind::Module
        };
        let evaluation = self.engine.with(|ctx| -> Result<Persistent> {
            if format == ModuleFormat::CommonJs {
                if let Err(error) = commonjs::run_main(ctx, &identity) {
                    event_loop::handle_exception(ctx, error, "uncaughtException")?;
                }
                let promise = Promise::new(ctx)?;
                promise.resolve(ctx.undefined())?;
                return Ok(Persistent::save(promise.as_value()));
            }
            let promise = evaluation::import_module(ctx, "tuki:main", &identity)
                .map_err(|error| event_loop::exception(ctx, error))?;
            Ok(Persistent::save(promise.as_value()))
        });

        self.run_evaluation(evaluation, entry).await
    }

    /// Run a classic Web Worker entry as a script rather than a module.
    pub async fn execute_classic_script(&mut self, path: &str) -> Result<()> {
        self.ensure_usable()?;
        let identity = source::canonical_source_identity(path)?;
        let code = std::fs::read_to_string(crate::module_loader::identity::file_path(&identity)?)?;
        let evaluation = self.engine.with(|ctx| -> Result<Persistent> {
            let source = ak::Utf16String::from_utf8(&code);
            let script = libjs_rust::api::Script::parse_with_filename(ctx.vm(), &source, ctx.realm()?, &identity)
                .map_err(|errors| event_loop::exception(ctx, evaluation::parse_error(&identity, &errors)))?;
            if let Err(error) = ctx.vm().run_script(script, None) {
                event_loop::handle_exception(ctx, values::Error::from_throw(ctx, error), "uncaughtException")?;
            }
            let promise = Promise::new(ctx)?;
            promise.resolve(ctx.undefined())?;
            Ok(Persistent::save(promise.as_value()))
        });
        self.run_evaluation(evaluation, EntryKind::Script).await
    }

    pub async fn execute_main(&mut self, code: &str, path: Option<&str>) -> Result<()> {
        // Built-in names are trusted by the resolver, including for cached modules.
        if path.is_some_and(|path| path.starts_with("tuki:") || path.starts_with("node:")) {
            return Err(TukiError::Exception(
                "Reserved entrypoint module name".into(),
            ));
        }

        let identity = path.map(source::canonical_source_identity).transpose()?;

        self.execute_source(
            ModuleSource {
                metadata: SourceMetadata {
                    identity: identity.as_deref().unwrap_or("tuki:main"),
                    origin: SourceOrigin::Memory,
                    content_type: None,
                },
                text: Cow::Borrowed(code),
            },
            false,
        )
        .await
    }

    /// Evaluate an ES module before the main entrypoint, retaining pending host work.
    /// The caller must subsequently execute the entrypoint or drop the runtime.
    pub async fn preload(&mut self, code: &str, path: &str) -> Result<()> {
        if path.starts_with("tuki:") || path.starts_with("node:") {
            return Err(TukiError::Exception("Reserved preload module name".into()));
        }
        let identity = source::canonical_source_identity(path)?;
        self.execute_source(
            ModuleSource {
                metadata: SourceMetadata {
                    identity: &identity,
                    origin: SourceOrigin::Memory,
                    content_type: None,
                },
                text: Cow::Borrowed(code),
            },
            true,
        )
        .await
    }

    async fn execute_source(&mut self, source: ModuleSource<'_>, preload: bool) -> Result<()> {
        self.ensure_usable()?;

        let evaluation = self.engine.with(|ctx: Ctx<'_>| {
            let result = (|| -> values::Result<Persistent> {
                let module = source::declare(ctx, source)?.raw(ctx)?;
                let promise = evaluation::evaluate(ctx, module)?;

                Ok(Persistent::save(promise.as_value()))
            })();

            result.map_err(|error| event_loop::exception(ctx, error))
        });

        if preload {
            let result = match evaluation {
                Ok(evaluation) => self.event_loop.run_preload(&self.engine, &evaluation).await,
                Err(error) => match self.event_loop.exit_requested() {
                    Some(code) => Err(TukiError::Exit(code)),
                    None => Err(error),
                },
            };
            if result.is_err() {
                self.event_loop.cancel_all(self.engine.vm());
            }
            result
        } else {
            self.run_evaluation(evaluation, EntryKind::Module).await
        }
    }

    /// LibJS interrupts cannot be cleared, so an exited runtime runs no more code.
    fn ensure_usable(&self) -> Result<()> {
        if self.engine.vm().interrupt_requested() {
            return Err(TukiError::Terminated);
        }

        Ok(())
    }

    async fn run_evaluation(
        &mut self,
        evaluation: Result<Persistent>,
        entry: EntryKind,
    ) -> Result<()> {
        let result = match evaluation {
            Ok(evaluation) => {
                self.event_loop
                    .run_entry(&self.engine, &evaluation, entry)
                    .await
            }
            // A synchronous entrypoint can request an exit before the loop starts.
            Err(error) => match self.event_loop.exit_requested() {
                Some(code) => Err(TukiError::Exit(code)),
                None => {
                    // A synchronous CommonJS evaluation can fail before run_entry.
                    if !self.engine.vm().interrupt_requested() {
                        let notification = self.engine.with(|ctx| {
                            event_loop::emit_lifecycle(ctx, "exit", &[ctx.number(1.0)])
                        });
                        if let Some(code) = self.event_loop.exit_requested() {
                            Err(TukiError::Exit(code))
                        } else {
                            match notification {
                                Ok(_) => Err(error),
                                Err(error) => Err(error),
                            }
                        }
                    } else {
                        Err(error)
                    }
                }
            },
        };

        if result.is_err() {
            self.event_loop.cancel_all(self.engine.vm());
        }

        result
    }

    /// The exit code JavaScript set for normal completion, such as `process.exitCode`.
    /// An explicit exit request is reported as [`TukiError::Exit`] instead.
    pub fn interrupt_handle(&self) -> InterruptHandle {
        self.interrupt.clone()
    }

    pub fn exit_code(&self) -> Option<i32> {
        self.event_loop.exit_code()
    }
}

impl Drop for Tuki {
    fn drop(&mut self) {
        *self.interrupt.0.lock().unwrap_or_else(|error| error.into_inner()) = None;
        let vm = self.engine.vm();

        // Abort native futures first so none completes into a VM that is going away.
        self.event_loop.cancel_all(vm);
        self.resolution.release();
        self.engine.with(|ctx| {
            if let Err(error) = crate::ops::native_addon_shutdown(ctx) {
                eprintln!("Native addon shutdown: {error}");
            }
        });

        // Extension state may hold Persistent values, which must go before the VM.
        self.state.clear();

        if let Ok(host) = HostState::get(vm) {
            host.release(vm);
        }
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
