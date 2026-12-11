//! Modules whose exports native code provides: native operation modules, JSON, the
//! ESM view of CommonJS modules, and private providers such as `tuki:core/lazy`.

use std::cell::Cell;

use ak::Utf16FlyString;
use libjs_rust::api::{self, Gc, GcRefCell, Module, SyntheticModule, Trace, Visitor};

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

        let index = self
            .steps
            .names
            .iter()
            .position(|export| export == name)
            .ok_or_else(|| {
                Error::message(format!("{}: undeclared export {name}", self.steps.identity))
            })?;

        self.module
            .set_synthetic_module_export(
                self.ctx.vm(),
                &Utf16FlyString::from_utf8(name),
                value.raw(),
            )
            .map_err(|error| Error::from_throw(self.ctx, error))?;
        self.steps.values.borrow_mut(self.ctx.vm())[index] = value.raw();

        Ok(())
    }
}

type Evaluate = for<'a, 'js> fn(Ctx<'js>, &str, &Exports<'a, 'js>) -> Result<()>;

struct Steps {
    identity: String,
    names: Vec<String>,
    evaluate: Evaluate,
    evaluated: Cell<bool>,
    // LibJS links a synthetic module again for each graph that reaches it, which gives it
    // a new environment with undefined bindings, and then runs its steps again. The first
    // run's values are kept here so that every importer sees the same export values.
    values: GcRefCell<Vec<api::Value>>,
}

// SAFETY: The cached export values are the only cells the steps hold, and the
// GcRefCell is never written while a collection traces it.
unsafe impl Trace for Steps {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.values.trace(visitor);
    }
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
        values: GcRefCell::new(vec![api::Value::UNDEFINED; names.len()]),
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
                // Copy the values out so no borrow is held while bindings are written.
                let values = steps.values.borrow().clone();

                for (name, value) in steps.names.iter().zip(values) {
                    module.set_synthetic_module_export(
                        vm,
                        &Utf16FlyString::from_utf8(name),
                        value,
                    )?;
                }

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
