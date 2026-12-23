use std::rc::Rc;

use libjs_sys::libjs_rust::api::{Gc, Module};

use crate::values::{Ctx, Result, persistent::ModuleRoot};

/// Creates the module record of a built-in. Called once per runtime and module.
pub type ModuleLoader = for<'js> fn(Ctx<'js>, &str) -> Result<ModuleRecord<'js>>;

/// An opaque, rooted module record returned by built-in module factories.
/// It belongs to its creating VM and cannot escape its context lifetime.
#[derive(Clone)]
pub struct ModuleRecord<'js> {
    ctx: Ctx<'js>,
    raw: Gc<Module>,
    _root: Rc<ModuleRoot>,
}

impl<'js> ModuleRecord<'js> {
    pub(crate) fn new(ctx: Ctx<'js>, raw: Gc<Module>) -> Self {
        Self {
            ctx,
            raw,
            _root: ModuleRoot::new(ctx, raw),
        }
    }

    pub(crate) fn raw(&self, ctx: Ctx<'_>) -> Result<Gc<Module>> {
        ctx.ensure_same_vm(self.ctx)?;

        Ok(self.raw)
    }
}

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
        (self.loader)(ctx, self.name)?.raw(ctx)
    }
}
