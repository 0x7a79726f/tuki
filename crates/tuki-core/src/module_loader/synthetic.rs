//! Modules whose exports native code provides: native operation modules, JSON, the
//! ESM view of CommonJS modules, and private providers such as `tuki:core/lazy`.

use std::cell::Cell;

use libjs_sys::ak::Utf16FlyString;
use libjs_sys::libjs_rust::api::{self, Gc, Module, SyntheticModule, Trace, Visitor};

use super::registry::ModuleRecord;

use crate::values::{Ctx, Error, Result, Value};

/// A Rust module of native operations, declared with `generate_ops_module!`.
pub trait NativeModule {
    fn export_names() -> &'static [&'static str];

    fn export<'js>(ctx: Ctx<'js>, name: &str) -> Result<Value<'js>>;
}

/// The exports of a synthetic module during its evaluation.
pub struct Exports<'a, 'js> {
    ctx: Ctx<'js>,
    module: &'a SyntheticModule,
    steps: &'a Steps,
}

impl<'js> Exports<'_, 'js> {
    /// Set an export declared when the module was created.
    pub fn set(&self, name: &str, value: Value<'js>) -> Result<()> {
        self.ctx.ensure_same_vm(value.ctx())?;

        if !self.steps.names.iter().any(|export| export == name) {
            return Err(Error::message(format!(
                "{}: undeclared export {name}",
                self.steps.identity
            )));
        }

        self.module
            .set_synthetic_module_export(
                self.ctx.vm(),
                &Utf16FlyString::from_utf8(name),
                value.raw(),
            )
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(())
    }
}

type Evaluate = for<'a, 'js> fn(Ctx<'js>, &str, &Exports<'a, 'js>) -> Result<()>;

struct Steps {
    identity: String,
    names: Vec<String>,
    evaluate: Evaluate,
    // LibJS evaluates a synthetic module again for each graph that reaches it. Its
    // environment already holds the exports, so the steps run only once.
    evaluated: Cell<bool>,
}

// SAFETY: The steps hold no garbage-collected values.
unsafe impl Trace for Steps {
    fn trace<'c>(&'c self, _visitor: &mut Visitor<'c>) {}
}

/// Create a synthetic module named `identity` that exports `names`. `evaluate` runs
/// once, when the module is first evaluated, and must set every export.
pub(crate) fn create(
    ctx: Ctx<'_>,
    identity: &str,
    names: &[&str],
    evaluate: Evaluate,
) -> Result<Gc<Module>> {
    let steps = Steps {
        identity: identity.to_owned(),
        names: names.iter().map(|name| (*name).to_owned()).collect(),
        evaluate,
        evaluated: Cell::new(false),
    };
    let names = names
        .iter()
        .map(|name| Utf16FlyString::from_utf8(name))
        .collect();
    let module = SyntheticModule::create(
        ctx.vm(),
        ctx.realm()?,
        names,
        steps,
        |vm, module, steps: &Steps| {
            let ctx = match Ctx::new(vm) {
                Ok(ctx) => ctx,
                Err(error) => {
                    return vm
                        .throw_completion_with_message(api::ErrorKind::Error, error.to_string());
                }
            };

            if steps.evaluated.get() {
                return Ok(());
            }

            let exports = Exports { ctx, module, steps };

            (steps.evaluate)(ctx, &steps.identity, &exports)
                .map_err(|error| error.into_throw(ctx))?;
            steps.evaluated.set(true);

            Ok(())
        },
        identity.to_owned(),
    );

    Ok(module.upcast())
}

/// Declare the module of a native operations type.
pub fn declare_native<'js, T: NativeModule>(
    ctx: Ctx<'js>,
    identity: &str,
) -> Result<ModuleRecord<'js>> {
    create(ctx, identity, T::export_names(), |ctx, _, exports| {
        for name in T::export_names() {
            exports.set(name, T::export(ctx, name)?)?;
        }

        Ok(())
    })
    .map(|module| ModuleRecord::new(ctx, module))
}
