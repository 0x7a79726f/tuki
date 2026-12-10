use crate::module_loader::{
    builtins::get_builtin,
    source::{self, ModuleSource, SourceMetadata, SourceOrigin},
    source_map::SourceMaps,
};
use crate::{
    error::TukiError,
    module_loader::{loader::ModuleLoader, resolver::ModuleResolver},
};
use rquickjs::{CatchResultExt, Context, Object, Persistent, Promise, Runtime};
use std::borrow::Cow;

use super::event_loop::EventLoop;
use std::env;

use crate::types::Result;

pub struct Tuki {
    _source_maps: SourceMaps,
    event_loop: EventLoop,
    runtime: Runtime,
    context: Context,
}

impl Tuki {
    pub fn new() -> Result<Self> {
        let runtime = Runtime::new()?;
        let context = Context::full(&runtime)?;
        let resolver = ModuleResolver::new();
        let loader = ModuleLoader::new();
        let event_loop = EventLoop::new();
        let source_maps = SourceMaps::default();

        runtime.set_loader(resolver, loader);
        event_loop.install_rejection_tracker(&runtime);

        context.with(|ctx| -> crate::types::Result<()> {
            let result = (|| -> rquickjs::Result<()> {
                let tuki_global = Object::new(ctx.clone())?;
                let no_color = match env::var("FORCE_COLOR").as_deref() {
                    Ok("0") => true,
                    Ok("") | Ok("1") | Ok("2") | Ok("3") | Ok("true") => false,
                    _ => {
                        env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty())
                            || env::var_os("NODE_DISABLE_COLORS").is_some_and(|v| !v.is_empty())
                    }
                };

                tuki_global.set("noColor", no_color)?;
                ctx.globals().set("Tuki", tuki_global)?;

                source_maps.install(&ctx)?;
                event_loop.install(&ctx)?;

                get_builtin("tuki:core/bootstrap")
                    .ok_or_else(|| rquickjs::Error::new_loading("tuki:core/bootstrap"))?
                    .load(&ctx)?
                    .eval()?
                    .1
                    .finish::<()>()?;

                Ok(())
            })();

            result
                .catch(&ctx)
                .map_err(|err| TukiError::Exception(err.to_string()))?;

            Ok(())
        })?;

        Ok(Self {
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
