use crate::module_loader::{
    builtins::BUILTIN_MODULES,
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

use super::event_loop::EventLoop;

use crate::types::Result;

pub struct Tuki {
    _state: Rc<State>,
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

    fn construct(extensions: Vec<Extension>, initial_state: State) -> Result<Self> {
        let core = Extension {
            modules: BUILTIN_MODULES,
            bootstrap: &["tuki:core/bootstrap"],
            ..Extension::new("core")
        };
        let registry = Rc::new(Registry::new(core, extensions)?);
        let runtime = Runtime::new()?;
        let context = Context::full(&runtime)?;
        let resolver = ModuleResolver(registry.clone());
        let loader = ModuleLoader(registry.clone());
        let event_loop = EventLoop::new();
        let source_maps = SourceMaps::default();
        let state = Rc::new(initial_state);

        runtime.set_loader(resolver, loader);
        event_loop.install_rejection_tracker(&runtime);

        context.with(|ctx| -> crate::types::Result<()> {
            let result = (|| -> rquickjs::Result<()> {
                state.install(&ctx)?;
                source_maps.install(&ctx)?;
                event_loop.install(&ctx)?;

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
            _source_maps: source_maps,
            runtime,
            context,
            event_loop,
        })
    }

    pub fn run_gc(&self) {
        self.runtime.run_gc();
    }

    pub async fn execute_main_module(&mut self, path: &str) -> Result<()> {
        let identity = source::canonical_file_identity(std::path::Path::new(path))?;
        let source = source::load_file(&identity)?;

        self.execute_source(source).await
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
                let module = source::declare(&ctx, source).catch(&ctx)?;
                let (_, promise) = module.eval().catch(&ctx)?;

                Ok(Persistent::save(&ctx, promise))
            });

        let result = match evaluation {
            Ok(evaluation) => self.event_loop.run(&self.context, evaluation).await,
            Err(err) => Err(err),
        };

        if result.is_err() {
            self.event_loop.cancel_all();
        }

        result
    }
}

#[derive(Default)]
pub struct RuntimeBuilder {
    extensions: Vec<Extension>,
    state: State,
}

impl RuntimeBuilder {
    pub fn extension(mut self, extension: Extension) -> Self {
        self.extensions.push(extension);

        self
    }

    pub fn state<T: 'static>(mut self, value: T) -> Self {
        self.state.insert_initial(value);

        self
    }

    pub fn build(self) -> Result<Tuki> {
        Tuki::construct(self.extensions, self.state)
    }
}
