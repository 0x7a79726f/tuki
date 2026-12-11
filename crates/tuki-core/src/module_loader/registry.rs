use libjs_rust::api::{Gc, Module};

use crate::values::{Ctx, Result};

/// Creates the module record of a built-in. Called once per runtime and module.
pub type ModuleLoader = for<'js> fn(Ctx<'js>, &str) -> Result<Gc<Module>>;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Public,
    Private,
    Strict,
}

pub struct BuiltinModule {
    pub name: &'static str,
    pub alias: Option<&'static str>,
    pub access: Access,
    loader: ModuleLoader,
}

impl BuiltinModule {
    pub const fn new(
        name: &'static str,
        alias: Option<&'static str>,
        access: Access,
        loader: ModuleLoader,
    ) -> Self {
        Self {
            name,
            alias,
            access,
            loader,
        }
    }

    pub fn is_private(&self) -> bool {
        self.access == Access::Private
    }

    pub(crate) fn load(&self, ctx: Ctx<'_>) -> Result<Gc<Module>> {
        (self.loader)(ctx, self.name)
    }
}
