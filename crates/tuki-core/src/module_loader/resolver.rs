use std::path::Path;

use rquickjs::{
    Ctx, Error, Result,
    loader::{ImportAttributes, Resolver},
};

use crate::module_loader::registry::Access;

use super::builtins::{is_builtin, resolve_builtin};

#[derive(Default)]
pub struct ModuleResolver {}

impl ModuleResolver {
    pub fn new() -> Self {
        Self {}
    }
}

impl Resolver for ModuleResolver {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> Result<String> {
        // builtin modules
        if let Some(module) = resolve_builtin(name) {
            if module.access == Access::Private && !is_builtin(base) {
                return Err(Error::new_resolving(base, name));
            }

            return Ok(module.name.to_owned());
        }

        // Reject unknown reserved specifiers.
        if name.starts_with("tuki:") || name.starts_with("node:") {
            return Err(Error::new_resolving(base, name));
        }

        let path = Path::new(name);

        let path = if path.is_absolute() {
            path.to_path_buf()
        } else if name.starts_with("./") || name.starts_with("../") {
            let parent = Path::new(base)
                .parent()
                .ok_or_else(|| Error::new_resolving(base, name))?;

            parent.join(path)
        } else {
            // Bare package specifiers are not supported yet.
            return Err(Error::new_resolving(base, name));
        };

        let canonical = path
            .canonicalize()
            .map_err(|err| Error::new_resolving_message(base, name, err.to_string()))?;

        canonical
            .to_str()
            .map(str::to_owned)
            .ok_or_else(|| Error::new_resolving_message(base, name, "Invalid module path"))
    }
}
