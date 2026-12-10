use crate::{
    error::TukiError,
    module_loader::{loader::ModuleLoader, resolver::ModuleResolver},
};
use rquickjs::{CatchResultExt, Context, Module, Object, Persistent, Promise, Runtime};

use super::event_loop::EventLoop;
use std::env;

use crate::types::Result;

pub struct Tuki {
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

                event_loop.install(&ctx)?;

                Module::evaluate(
                    ctx.clone(),
                    "tuki:core/bootstrap",
                    include_str!("../js/core/bootstrap.js"),
                )?
                .finish::<()>()?;

                Ok(())
            })();

            result
                .catch(&ctx)
                .map_err(|err| TukiError::Exception(err.to_string()))?;

            Ok(())
        })?;

        Ok(Self {
            runtime,
            context,
            event_loop,
        })
    }

    pub fn run_gc(&self) {
        self.runtime.run_gc();
    }

    pub async fn execute_main_module(&mut self, path: &str) -> Result<()> {
        let path = std::fs::canonicalize(path)?;
        let source = std::fs::read_to_string(&path)?;

        self.execute_main(&source, Some(&path.to_string_lossy()))
            .await
    }

    pub async fn execute_main(&mut self, code: &str, path: Option<&str>) -> Result<()> {
        // Built-in names are trusted by the resolver, including for cached modules.
        if path.is_some_and(|path| path.starts_with("tuki:") || path.starts_with("node:")) {
            return Err(TukiError::Exception(
                "Reserved entrypoint module name".into(),
            ));
        }

        let evaluation = self
            .context
            .with(|ctx| -> Result<Persistent<Promise<'static>>> {
                let promise =
                    Module::evaluate(ctx.clone(), path.unwrap_or("tuki:main"), code).catch(&ctx)?;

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
