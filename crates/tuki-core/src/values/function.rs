use libjs_rust::api::{
    self, Gc, NativeFunction, PropertyKey, ThrowCompletionOr, Trace, Visitor, Vm,
};

use super::persistent::RootedValue;
use super::{Ctx, Error, Object, Result, Value, Values};

/// A callable JavaScript object.
#[derive(Clone)]
pub struct Function<'js> {
    ctx: Ctx<'js>,
    raw: Gc<api::Object>,
    _root: RootedValue,
}

/// The arguments of a native call, read in order.
pub struct Arguments<'js> {
    ctx: Ctx<'js>,
    index: usize,
}

impl<'js> Arguments<'js> {
    fn new(ctx: Ctx<'js>) -> Self {
        Self { ctx, index: 0 }
    }

    pub fn ctx(&self) -> Ctx<'js> {
        self.ctx
    }

    /// The next argument, or `undefined` once all were read.
    #[allow(clippy::should_implement_trait, reason = "the cursor never ends")]
    pub fn next(&mut self) -> Value<'js> {
        let value = self.get(self.index);

        self.index += 1;

        value
    }

    pub fn get(&self, index: usize) -> Value<'js> {
        Value::from_raw(self.ctx, self.ctx.vm().argument(index))
    }

    pub fn len(&self) -> usize {
        self.ctx.vm().argument_count()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn remaining(&self) -> usize {
        self.len().saturating_sub(self.index)
    }

    pub fn this(&self) -> Value<'js> {
        Value::from_raw(self.ctx, self.ctx.vm().this_value())
    }
}

// Holds a Rust closure as the captures of a native function.
struct Closure<F>(F);

// SAFETY: The closure is 'static, so it cannot hold the lifetime-bound values of this
// module. Persistent values and owned exceptions have independent, revocable roots.
// Tracing therefore needs to visit no cells and reads none of the closure's Rust state.
unsafe impl<F: 'static> Trace for Closure<F> {
    fn trace<'c>(&'c self, _: &mut Visitor<'c>) {}
}

fn invoke<F>(vm: &Vm, closure: &Closure<F>) -> ThrowCompletionOr<api::Value>
where
    F: for<'a> Fn(&mut Arguments<'a>) -> Result<Value<'a>> + 'static,
{
    let ctx = match Ctx::new(vm) {
        Ok(ctx) => ctx,
        Err(error) => {
            return vm.throw_completion_with_message(api::ErrorKind::Error, error.to_string());
        }
    };
    let mut arguments = Arguments::new(ctx);

    match (closure.0)(&mut arguments) {
        Ok(value) => {
            ctx.ensure_same_vm(value.ctx())
                .map_err(|error| error.into_throw(ctx))?;

            Ok(value.raw())
        }
        Err(error) => Err(error.into_throw(ctx)),
    }
}

impl<'js> Function<'js> {
    pub(crate) fn from_raw(ctx: Ctx<'js>, raw: Gc<api::Object>) -> Self {
        Self {
            ctx,
            raw,
            _root: RootedValue::new(ctx, api::Value::from_object(raw)),
        }
    }

    pub(super) fn from_object(object: &Object<'js>) -> Self {
        Self {
            ctx: object.ctx,
            raw: object.raw,
            _root: object._root.clone(),
        }
    }

    pub(crate) fn raw(&self) -> Gc<api::Object> {
        self.raw
    }

    /// A native function named `name` that runs `behaviour` for each call.
    ///
    /// The closure must not capture JavaScript values other than [`super::Persistent`]
    /// ones. A function that roots a value which references the function itself is
    /// never collected before its runtime is dropped.
    pub fn new<F>(ctx: Ctx<'js>, name: &str, length: i32, behaviour: F) -> Result<Self>
    where
        F: for<'a> Fn(&mut Arguments<'a>) -> Result<Value<'a>> + 'static,
    {
        let realm = ctx.realm()?;
        let function = NativeFunction::create(
            ctx.vm(),
            Closure(behaviour),
            invoke::<F>,
            length,
            &PropertyKey::from_utf8(name),
            Some(realm),
            None,
            None,
        );

        Ok(Self::from_raw(ctx, function.upcast()))
    }

    /// Create a constructable JS function forwarding its receiver, new.target
    /// and rest-argument array to a native dispatcher. Capturing native LibJS
    /// functions themselves are not constructable.
    pub fn constructor_wrapper(&self, name: &str) -> Result<Self> {
        let ctx = self.ctx;
        let source = super::utf16(
            "(function(native) { 'use strict'; return function(...args) { return native(this, new.target, args); }; })",
        );
        let script = api::Script::parse_with_filename(
            ctx.vm(),
            &source,
            ctx.realm()?,
            "tuki:native-constructor",
        )
        .map_err(|_| Error::message("Could not compile native constructor wrapper"))?;
        let factory = ctx
            .vm()
            .run_script(script, None)
            .map_err(|error| Error::from_throw(ctx, error))?;
        let factory = Value::from_raw(ctx, factory)
            .as_function()
            .ok_or_else(|| Error::type_error("Invalid native constructor factory"))?;
        let function = factory
            .call(ctx.undefined(), &[self.as_value()])?
            .as_function()
            .ok_or_else(|| Error::type_error("Invalid native constructor"))?;
        function.as_object().define_descriptor(
            ctx.string("name"),
            Some(ctx.string(name)),
            None,
            None,
            false,
            false,
            true,
        )?;
        Ok(function)
    }

    pub fn construct(&self, arguments: &[Value<'js>]) -> Result<Value<'js>> {
        if !self.as_value().raw().is_constructor() {
            return Err(Error::type_error("Value is not a constructor"));
        }
        for argument in arguments {
            self.ctx.ensure_same_vm(argument.ctx())?;
        }
        let raw: Vec<_> = arguments.iter().map(Value::raw).collect();
        // The caller's arguments keep every raw cell rooted across the call.
        let result = api::construct(
            self.ctx.vm(),
            self.as_value().raw().as_function(),
            &raw,
            None,
        )
        .map_err(|error| Error::from_throw(self.ctx, error))?;
        Ok(Object::from_raw(self.ctx, result).as_value())
    }

    pub fn ctx(&self) -> Ctx<'js> {
        self.ctx
    }

    pub fn as_value(&self) -> Value<'js> {
        Value::with_root(
            self.ctx,
            api::Value::from_object(self.raw),
            self._root.clone(),
        )
    }

    pub fn as_object(&self) -> Object<'js> {
        Object {
            ctx: self.ctx,
            raw: self.raw,
            _root: self._root.clone(),
        }
    }

    /// Call with `this` and the given arguments.
    pub fn call(&self, this: Value<'js>, arguments: &[Value<'js>]) -> Result<Value<'js>> {
        self.ctx.ensure_same_vm(this.ctx())?;

        for argument in arguments {
            self.ctx.ensure_same_vm(argument.ctx())?;
        }

        // Keep small argument lists on the stack, where the collector scans them.
        let mut raw = [api::Value::UNDEFINED; 8];

        if arguments.len() <= raw.len() {
            for (slot, argument) in raw.iter_mut().zip(arguments) {
                *slot = argument.raw();
            }

            return self.call_raw(this.raw(), &raw[..arguments.len()]);
        }

        let values = Values::new(self.ctx);

        for argument in arguments {
            values.push(argument.clone())?;
        }

        self.call_values(this, &values)
    }

    /// Call with `this` and arguments kept in a collector-visible list.
    pub fn call_values(&self, this: Value<'js>, arguments: &Values<'js>) -> Result<Value<'js>> {
        self.ctx.ensure_same_vm(this.ctx())?;
        self.ctx.ensure_same_vm(arguments.ctx)?;

        // Release the list borrow before callbacks can re-enter native code.
        let raw = arguments.raw().to_vec();

        self.call_raw(this.raw(), &raw)
    }

    fn call_raw(&self, this: api::Value, arguments: &[api::Value]) -> Result<Value<'js>> {
        let function = api::Value::from_object(self.raw);
        let result = api::call(self.ctx.vm(), function, this, arguments)
            .map_err(|error| Error::from_throw(self.ctx, error))?;

        Ok(Value::from_raw(self.ctx, result))
    }
}
