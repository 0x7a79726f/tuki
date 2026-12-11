use std::rc::Rc;

use rquickjs::{
    Ctx, Error, Module, Result,
    loader::{ImportAttributes, Loader},
    module::Declared,
};

use super::resolver::{ModuleResolution, validate_attributes};

pub struct ModuleLoader(pub(crate) Rc<ModuleResolution>);

impl Loader for ModuleLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        attributes: Option<ImportAttributes<'js>>,
    ) -> Result<Module<'js, Declared>> {
        validate_attributes(ctx, name, attributes.as_ref())?;

        if let Some(module) = self.0.registry.get(name) {
            return module.load(ctx);
        }

        // Only the resolver produces these names, for modules that received an injected require.
        if name.starts_with(super::commonjs::REQUIRE_PREFIX) {
            return super::commonjs::declare_require(ctx, name);
        }

        // Only the resolver produces these names, for private built-in importers.
        if name.starts_with(super::lazy::LAZY_PREFIX) {
            return super::lazy::declare(ctx, name);
        }

        if name.starts_with("file:") {
            let source = super::source::load_file(name).map_err(|error| match error {
                crate::error::TukiError::Resolution(error) => error.throw(ctx),
                error => rquickjs::Exception::throw_message(ctx, &error.to_string()),
            })?;

            return super::source::declare(ctx, source);
        }

        Err(Error::new_loading(name))
    }
}
