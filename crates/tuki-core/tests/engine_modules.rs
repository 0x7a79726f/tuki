//! Probes for engine guarantees required by synchronous module interoperability.

use rquickjs::{Context, Module, Runtime, Value, promise::PromiseState};

#[test]
fn synchronous_module_evaluation_does_not_drain_unrelated_jobs() {
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();

    context.with(|ctx| {
        ctx.eval::<(), _>(
            r#"
            globalThis.jobs = 0;

            Promise.resolve().then(() => jobs++);
        "#,
        )
        .unwrap();
        let module = Module::declare(
            ctx.clone(),
            "file:///probe.mjs",
            r#"
            globalThis.evaluations = (globalThis.evaluations || 0) + 1;

            export let counter = 1;

            export function increment() {
                counter++;
            }
        "#,
        )
        .unwrap();
        let (evaluated, promise) = module.clone().eval().unwrap();

        assert_eq!(promise.state(), PromiseState::Resolved);
        assert_eq!(ctx.globals().get::<_, u32>("jobs").unwrap(), 0);

        let namespace = evaluated.namespace().unwrap();
        let increment: rquickjs::Function = namespace.get("increment").unwrap();

        increment.call::<_, ()>(()).unwrap();

        assert_eq!(namespace.get::<_, u32>("counter").unwrap(), 2);

        let (second, second_promise) = module.eval().unwrap();

        assert_eq!(second_promise.state(), PromiseState::Resolved);
        assert_eq!(second.namespace().unwrap(), namespace);
        assert_eq!(ctx.globals().get::<_, u32>("evaluations").unwrap(), 1);
    });
}

#[test]
fn evaluating_top_level_await_already_runs_side_effects_before_pending_result() {
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();

    context.with(|ctx| {
        let module = Module::declare(
            ctx.clone(),
            "file:///async.mjs",
            r#"
            globalThis.sideEffect = true;

            await new Promise(() => {});
        "#,
        )
        .unwrap();
        let (_, promise) = module.eval().unwrap();

        assert_eq!(promise.state(), PromiseState::Pending);
        assert!(ctx.globals().get::<_, bool>("sideEffect").unwrap());
    });
}

#[test]
fn rejected_evaluation_retains_original_exception_without_running_jobs() {
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();

    context.with(|ctx| {
        ctx.eval::<(), _>("globalThis.original = { marker: true };")
            .unwrap();
        let module = Module::declare(ctx.clone(), "file:///failed.mjs", "throw original;").unwrap();
        let (_, promise) = module.eval().unwrap();

        assert_eq!(promise.state(), PromiseState::Rejected);

        let error = promise.result::<Value>().unwrap().unwrap_err();

        assert!(error.is_exception());
        assert_eq!(
            ctx.catch(),
            ctx.globals().get::<_, Value>("original").unwrap()
        );
    });
}

#[test]
fn synthetic_modules_preserve_default_identity_and_named_export_snapshots() {
    use rquickjs::{
        Ctx, Object, Result,
        module::{Declarations, Exports, ModuleDef},
    };

    struct Synthetic;

    impl ModuleDef for Synthetic {
        fn declare(declarations: &Declarations<'_>) -> Result<()> {
            declarations.declare("default")?;
            declarations.declare("module.exports")?;
            declarations.declare("answer")?;

            Ok(())
        }

        fn evaluate<'js>(ctx: &Ctx<'js>, exports: &Exports<'js>) -> Result<()> {
            let value: Object = ctx.globals().get("nativeExports")?;
            let answer: i32 = value.get("answer")?;

            exports.export("default", value.clone())?;
            exports.export("module.exports", value)?;
            exports.export("answer", answer)?;

            Ok(())
        }
    }

    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();

    context.with(|ctx| {
        let original = Object::new(ctx.clone()).unwrap();

        original.set("answer", 42).unwrap();
        ctx.globals()
            .set("nativeExports", original.clone())
            .unwrap();

        let module = Module::declare_def::<Synthetic, _>(ctx, "file:///synthetic.cjs").unwrap();
        let (evaluated, promise) = module.eval().unwrap();
        let namespace = evaluated.namespace().unwrap();

        assert_eq!(promise.state(), PromiseState::Resolved);
        assert_eq!(namespace.get::<_, Object>("default").unwrap(), original);
        assert_eq!(
            namespace.get::<_, Object>("module.exports").unwrap(),
            original
        );
        assert_eq!(namespace.get::<_, i32>("answer").unwrap(), 42);

        original.set("answer", 43).unwrap();

        assert_eq!(
            namespace
                .get::<_, Object>("default")
                .unwrap()
                .get::<_, i32>("answer")
                .unwrap(),
            43
        );
        assert_eq!(namespace.get::<_, i32>("answer").unwrap(), 42);
    });
}

#[test]
fn dynamic_import_in_a_script_wrapper_uses_its_compilation_filename() {
    use rquickjs::{
        Ctx, Object, Promise, Result,
        context::EvalOptions,
        loader::{ImportAttributes, Loader, Resolver},
        module::Declared,
    };
    use std::{cell::RefCell, rc::Rc};

    struct ProbeResolver(Rc<RefCell<Vec<(String, String)>>>);

    impl Resolver for ProbeResolver {
        fn resolve<'js>(
            &mut self,
            _: &Ctx<'js>,
            base: &str,
            name: &str,
            _: Option<ImportAttributes<'js>>,
        ) -> Result<String> {
            self.0.borrow_mut().push((base.into(), name.into()));

            Ok("file:///project/lib/dependency.mjs".into())
        }
    }

    struct ProbeLoader;

    impl Loader for ProbeLoader {
        fn load<'js>(
            &mut self,
            ctx: &Ctx<'js>,
            name: &str,
            _: Option<ImportAttributes<'js>>,
        ) -> Result<Module<'js, Declared>> {
            Module::declare(ctx.clone(), name, "export default 42;")
        }
    }

    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();
    let requests = Rc::new(RefCell::new(Vec::new()));

    runtime.set_loader(ProbeResolver(requests.clone()), ProbeLoader);

    context.with(|ctx| {
        let mut options = EvalOptions::default();

        options.filename = Some("file:///project/lib/library.cjs".into());
        options.strict = false;

        let wrapper: rquickjs::Function = ctx
            .eval_with_options(
                r#"
            (function (exports, require, module, __filename, __dirname) {
                return import('./dependency.mjs');
            })
        "#,
                options,
            )
            .unwrap();
        let promise: Promise = wrapper.call(()).unwrap();

        // This probe exercises ordinary asynchronous import completion, not a require path.
        let namespace: Object = promise.finish().unwrap();

        assert_eq!(namespace.get::<_, i32>("default").unwrap(), 42);
    });

    assert_eq!(
        *requests.borrow(),
        vec![(
            "file:///project/lib/library.cjs".into(),
            "./dependency.mjs".into(),
        )]
    );
}
