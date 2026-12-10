use crate::extension::Registry;
use std::{path::Path, rc::Rc};

use rquickjs::{
    Ctx, Error, Module, Result,
    loader::{ImportAttributes, Loader},
    module::Declared,
};

pub struct ModuleLoader(pub(crate) Rc<Registry>);

impl Loader for ModuleLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> Result<Module<'js, Declared>> {
        if let Some(module) = self.0.get(name) {
            return module.load(ctx);
        }

        if Path::new(name).is_absolute() {
            let source = super::source::load_file(name)
                .map_err(|error| Error::new_loading_message(name, error.to_string()))?;

            return super::source::declare(ctx, source);
        }

        Err(Error::new_loading(name))
    }
}
