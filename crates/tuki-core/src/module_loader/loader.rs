use std::{fs, path::Path};

use rquickjs::{
    Ctx, Error, Module, Result,
    loader::{ImportAttributes, Loader},
    module::Declared,
};

#[derive(Default)]
pub struct ModuleLoader {}

impl ModuleLoader {
    pub fn new() -> Self {
        Self {}
    }
}

impl Loader for ModuleLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> Result<Module<'js, Declared>> {
        if let Some(module) = super::builtins::get_builtin(name) {
            return module.load(ctx);
        }

        if Path::new(name).is_absolute() {
            let source =
                fs::read(name).map_err(|err| Error::new_loading_message(name, err.to_string()))?;

            return Module::declare(ctx.clone(), name, source);
        }

        Err(Error::new_loading(name))
    }
}
