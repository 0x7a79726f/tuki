use crate::{
    error::TukiError,
    module_loader::{loader::ModuleLoader, resolver::ModuleResolver},
};
use rquickjs::{CatchResultExt, Context, Module, Object, Runtime};
use std::env;

use crate::types::Result;

pub struct Tuki {
    runtime: Runtime,
    context: Context,
}

impl Tuki {
    pub fn new() -> Result<Self> {
        let runtime = Runtime::new()?;
        let context = Context::full(&runtime)?;
        let resolver = ModuleResolver::new();
        let loader = ModuleLoader::new();

        runtime.set_loader(resolver, loader);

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

        Ok(Self { runtime, context })
    }

    pub fn run_gc(&self) {
        self.runtime.run_gc();
    }

    pub fn execute_main_module(&self, path: &str) -> Result<()> {
        let path = std::fs::canonicalize(path)?;
        let source = std::fs::read_to_string(&path)?;

        self.execute_main(&source, Some(&path.to_string_lossy()))
    }

    pub fn execute_main(&self, code: &str, path: Option<&str>) -> Result<()> {
        self.context.with(|ctx| {
            Module::evaluate(
                ctx,
                match path {
                    Some(p) => p,
                    None => "tuki:main",
                },
                code,
            )?
            .finish::<()>()
        })?;

        Ok(())
    }
}
