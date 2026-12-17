use std::{cell::RefCell, rc::Rc};

use super::{
    ArrayBuffer, Error, FromJs, Function, IntoJs, JsString, NativeObject, Object, Persistent,
    Promise, Uint8Array, Value, Values,
};
use crate::runtime::engine::Engine;

#[test]
fn string_utf8_views_preserve_scalars_and_replace_lone_surrogates() {
    let engine = Engine::new().unwrap();

    engine.with(|ctx| {
        for text in ["ascii", "\u{ff}", "\u{1f4a9}"] {
            let string = JsString::from_js(ctx, ctx.string(text)).unwrap();

            assert_eq!(string.with_utf8(str::to_owned), text);
        }

        let string = JsString::from_js(ctx, ctx.string_from_utf16(&[0xd800, 0x61])).unwrap();

        assert_eq!(string.with_utf8(str::to_owned), "\u{fffd}a");
    });
}

#[test]
fn escaped_roots_are_revoked_before_vm_destruction() {
    let (persistent, exception) = {
        let engine = Engine::new().unwrap();

        engine.with(|ctx| {
            let value = Object::new(ctx).unwrap().as_value();

            (Persistent::save(value.clone()), Error::throw(value))
        })
    };
    let clone = persistent.clone();
    let replacement = Engine::new().unwrap();

    replacement.with(|ctx| {
        assert!(persistent.restore::<Value>(ctx).is_err());
        assert!(clone.value(ctx).is_err());

        let error = exception.into_value(ctx);
        let message: String = error.as_object().unwrap().get("message").unwrap();

        assert_eq!(message, "The JavaScript runtime was dropped");
    });
}

#[test]
fn values_cannot_cross_runtime_boundaries() {
    let first = Engine::new().unwrap();
    let second = Engine::new().unwrap();

    first.with(|source| {
        second.with(|target| {
            let object = Object::new(source).unwrap();
            let value = object.as_value();
            let persistent = Persistent::save(value.clone());
            let target_object = Object::new(target).unwrap();
            let function =
                Function::new(target, "identity", 1, |arguments| Ok(arguments.next())).unwrap();
            let promise = Promise::new(target).unwrap();
            let values = Values::new(target);

            assert!(persistent.restore::<Object>(target).is_err());
            assert!(value.clone().into_js(target).is_err());
            assert!(Object::from_js(target, value.clone()).is_err());
            assert!(target_object.set("foreign", value.clone()).is_err());
            assert!(function.call(value.clone(), &[]).is_err());
            assert!(
                function
                    .call(target.undefined(), std::slice::from_ref(&value))
                    .is_err()
            );
            assert!(values.push(value.clone()).is_err());
            assert!(promise.resolve(value.clone()).is_err());
            assert!(promise.reject(value).is_err());
        });
    });
}

#[test]
fn heap_stored_values_survive_collection_without_stack_roots() {
    let engine = Engine::new().unwrap();

    engine.with(|ctx| {
        let object = Object::new(ctx).unwrap();

        object.define("answer", 42).unwrap();

        let objects = Box::new([object]);
        let functions = Box::new(
            Function::new(ctx, "answer", 0, |arguments| {
                Ok(arguments.ctx().number(42.0))
            })
            .unwrap(),
        );
        let promises = Box::new([Promise::new(ctx).unwrap()]);
        let buffers = Box::new([ArrayBuffer::new(ctx, &[1, 2, 3]).unwrap()]);
        let arrays = Box::new([Uint8Array::new(ctx, &[4, 5, 6]).unwrap()]);
        let strings = Box::new([JsString::from_js(ctx, ctx.string("rooted")).unwrap()]);
        let native = Box::new([NativeObject::new(ctx, String::from("native")).unwrap()]);
        let values: Vec<_> = [ctx.string("value"), objects[0].as_value()]
            .into_iter()
            .collect();

        // SAFETY: Every host-held cell has a precise root, including the realm and
        // every wrapper above. No raw cell escapes into an untraced container.
        unsafe { ctx.vm().heap().collect_garbage_without_scanning_the_stack() };

        assert_eq!(objects[0].get::<i32>("answer").unwrap(), 42);
        assert_eq!(
            functions.call(ctx.undefined(), &[]).unwrap().as_number(),
            Some(42.0)
        );
        promises[0].resolve(ctx.number(7.0)).unwrap();
        assert_eq!(promises[0].result().as_number(), Some(7.0));
        assert!(buffers[0].as_value().is_object());
        assert_eq!(arrays[0].byte_length().unwrap(), 3);
        assert_eq!(strings[0].to_utf8(), "rooted");
        assert_eq!(&*native[0].borrow().unwrap(), "native");
        assert_eq!(values[0].as_string().as_deref(), Some("value"));
        assert_eq!(
            values[1].as_object().unwrap().get::<i32>("answer").unwrap(),
            42
        );
    });
}

#[test]
fn restored_values_keep_their_root_after_the_persistent_handle_is_dropped() {
    let engine = Engine::new().unwrap();

    engine.with(|ctx| {
        let restored = {
            let object = Object::new(ctx).unwrap();
            object.define("answer", 42).unwrap();
            let persistent = Persistent::save(object.as_value());

            Box::new([
                persistent.value(ctx).unwrap(),
                persistent.value(ctx).unwrap(),
            ])
        };

        // SAFETY: Restored values retain precise roots independently of the
        // original object and persistent handle, including in heap containers.
        unsafe { ctx.vm().heap().collect_garbage_without_scanning_the_stack() };

        for value in restored.iter() {
            assert_eq!(value.as_object().unwrap().get::<i32>("answer").unwrap(), 42);
        }
        assert!(restored[0].strict_equals(&restored[1]));
    });
}

#[test]
fn native_callback_reentry_reports_borrow_conflicts() {
    let engine = Engine::new().unwrap();
    let calls = Rc::new(RefCell::new(0));

    engine.with(|ctx| {
        let state = NativeObject::new(ctx, 10_u32).unwrap();
        let saved = Persistent::save(state.as_value());
        let calls = calls.clone();
        let callback = Function::new(ctx, "reenter", 0, move |arguments| {
            *calls.borrow_mut() += 1;

            let state: NativeObject<u32> = saved.restore(arguments.ctx())?;
            let mut value = state.borrow_mut()?;

            *value += 1;

            Ok(arguments.ctx().undefined())
        })
        .unwrap();
        let guard = state.borrow_mut().unwrap();

        assert!(callback.call(ctx.undefined(), &[]).is_err());
        assert_eq!(*guard, 10);

        drop(guard);

        callback.call(ctx.undefined(), &[]).unwrap();
        assert_eq!(*state.borrow().unwrap(), 11);
    });

    assert_eq!(*calls.borrow(), 2);
}

#[test]
fn forgetting_a_value_does_not_leave_a_root_in_a_destroyed_vm() {
    for _ in 0..10 {
        let engine = Engine::new().unwrap();

        engine.with(|ctx| {
            std::mem::forget(Object::new(ctx).unwrap());
        });
    }
}

#[test]
fn module_records_are_rooted_and_reject_other_runtimes() {
    use crate::module_loader::synthetic::{self, NativeModule};

    struct EmptyModule;

    impl NativeModule for EmptyModule {
        fn export_names() -> &'static [&'static str] {
            &[]
        }

        fn export<'js>(_: super::Ctx<'js>, _: &str) -> super::Result<Value<'js>> {
            Err(Error::message("The empty module has no exports"))
        }
    }

    let first = Engine::new().unwrap();
    let second = Engine::new().unwrap();

    first.with(|ctx| {
        let modules =
            Box::new([synthetic::declare_native::<EmptyModule>(ctx, "test:root").unwrap()]);

        // SAFETY: The opaque record roots the module even in a Rust heap container.
        // The engine separately roots its realm and host state.
        unsafe { ctx.vm().heap().collect_garbage_without_scanning_the_stack() };

        assert_eq!(modules[0].raw(ctx).unwrap().filename(), "test:root");

        second.with(|other| {
            assert!(modules[0].raw(other).is_err());
        });

        // Shutdown must revoke even leaked factory results before destroying the heap.
        std::mem::forget(modules);
    });
}

#[test]
fn native_state_destructors_run_on_the_owner_thread() {
    use std::{
        cell::Cell,
        thread::{self, ThreadId},
    };

    struct ThreadBound {
        owner: ThreadId,
        dropped: Rc<Cell<usize>>,
    }

    impl Drop for ThreadBound {
        fn drop(&mut self) {
            assert_eq!(thread::current().id(), self.owner);
            self.dropped.set(self.dropped.get() + 1);
        }
    }

    let dropped = Rc::new(Cell::new(0));
    let engine = Engine::new().unwrap();

    engine.with(|ctx| {
        let objects = Values::new(ctx);

        for _ in 0..20_000 {
            let object = NativeObject::new(
                ctx,
                ThreadBound {
                    owner: thread::current().id(),
                    dropped: dropped.clone(),
                },
            )
            .unwrap();

            objects.push(object.as_value()).unwrap();
        }

        ctx.vm().heap().collect_garbage();

        assert_eq!(dropped.get(), 0);
    });

    engine.with(|ctx| {
        // SAFETY: All temporary wrappers and the rooted list are gone. Engine roots
        // retain the realm and host state; no unrooted cell is used after collection.
        unsafe { ctx.vm().heap().collect_garbage_without_scanning_the_stack() };
    });
    engine.adapter().dispatch().unwrap();

    drop(engine);

    assert_eq!(dropped.get(), 20_000);
}

fn call_for_array<'js>(function: &Function<'js>, arguments: &[Value<'js>]) -> Object<'js> {
    function
        .call(function.ctx().undefined(), arguments)
        .unwrap()
        .as_object()
        .unwrap()
}

#[test]
fn uncurried_functions_forward_the_receiver_and_only_passed_arguments() {
    let engine = Engine::new().unwrap();

    engine.with(|ctx| {
        let source: Vec<u16> =
            "'use strict'; (function (a, b, c) { return [this, arguments.length, a, b, c]; })"
                .encode_utf16()
                .collect();
        let target = Function::from_js(ctx, ctx.evaluate_script(&source).unwrap()).unwrap();
        let uncurried = target.uncurry_this().unwrap();
        let receiver = Object::new(ctx).unwrap().as_value();

        // Fewer arguments than the target declares: the missing ones stay absent.
        let result = call_for_array(&uncurried, &[receiver.clone(), ctx.number(1.0)]);

        assert!(result.get::<Value>("0").unwrap().strict_equals(&receiver));
        assert_eq!(result.get::<f64>("1").unwrap(), 1.0);
        assert_eq!(result.get::<f64>("2").unwrap(), 1.0);
        assert!(result.get::<Value>("3").unwrap().is_undefined());

        // No receiver at all.
        let result = call_for_array(&uncurried, &[]);

        assert!(result.get::<Value>("0").unwrap().is_undefined());
        assert_eq!(result.get::<f64>("1").unwrap(), 0.0);

        // More arguments than fit in the inline buffer.
        let mut arguments = vec![receiver.clone()];
        arguments.extend((0..12).map(|index| ctx.number(f64::from(index))));
        let result = call_for_array(&uncurried, &arguments);

        assert_eq!(result.get::<f64>("1").unwrap(), 12.0);
        assert_eq!(result.get::<f64>("4").unwrap(), 2.0);
    });
}
