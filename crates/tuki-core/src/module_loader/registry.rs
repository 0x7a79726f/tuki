use rquickjs::{Ctx, Module, Result, module::Declared};

type ModuleLoader = for<'js> fn(&Ctx<'js>, &str) -> Result<Module<'js, Declared>>;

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

    pub fn load<'js>(&self, ctx: &Ctx<'js>) -> Result<Module<'js, Declared>> {
        (self.loader)(ctx, self.name)
    }
}
