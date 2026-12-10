use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use rquickjs::{
    CatchResultExt, Context, Ctx, Exception, IntoJs, Module, Persistent, Promise, Runtime, Value,
};
use tuki_core::{error::TukiError, runtime, runtime::event_loop::EventLoop};
use tuki_macros::{generate_ops_module, op};

#[op]
async fn double(value: u32) -> Result<u32, String> {
    Ok(value * 2)
}

#[op]
async fn fail() -> Result<(), String> {
    Err("native failure".into())
}

struct ConversionFailure;

impl<'js> IntoJs<'js> for ConversionFailure {
    fn into_js(self, ctx: &Ctx<'js>) -> rquickjs::Result<Value<'js>> {
        Err(Exception::throw_type(ctx, "conversion failure"))
    }
}

#[op]
async fn bad_conversion() -> Result<ConversionFailure, String> {
    Ok(ConversionFailure)
}

#[op]
async fn task_panic() -> Result<(), String> {
    // Simulates an unexpected failure in a third-party native future.
    panic!("native task panic")
}

generate_ops_module!(
    ops = [double, fail, bad_conversion, task_panic],
    name = TestOps
);

fn setup() -> (Runtime, Context, EventLoop) {
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();
    let event_loop = EventLoop::new();

    context.with(|ctx| {
        event_loop.install(&ctx).unwrap();
        Module::declare_def::<TestOps, _>(ctx, "test:ops").unwrap();
    });
    event_loop.install_rejection_tracker(&runtime);

    (runtime, context, event_loop)
}

fn evaluate(context: &Context, source: &str) -> Persistent<Promise<'static>> {
    context.with(|ctx| {
        let promise = Module::evaluate(ctx.clone(), "main", source)
            .catch(&ctx)
            .unwrap();

        Persistent::save(&ctx, promise)
    })
}

#[tokio::test]
async fn macro_generated_async_operations_resolve_reject_and_convert() {
    let (_runtime, context, mut event_loop) = setup();
    let evaluation = evaluate(
        &context,
        r#"
            const { double, fail, badConversion } = await import('test:ops');
            const values = await Promise.all([double(10), double(21), double(0)]);

            if (values.join(',') !== '20,42,0') throw new Error('wrong results');

            for (const [operation, message, constructor] of [
                [fail, 'native failure', Error],
                [badConversion, 'conversion failure', TypeError],
            ]) {
                let rejected = false;

                try {
                    await operation();
                } catch (error) {
                    if (!(error instanceof constructor) || !error.message.includes(message))
                        throw error;
                    rejected = true;
                }
                if (!rejected) throw new Error('operation did not reject');
            }

            let invalid = false;

            try {
                double(Symbol());
            } catch (error) {
                invalid = error instanceof TypeError;
            }
            if (!invalid) throw new Error('invalid argument was accepted');
        "#,
    );

    tokio::time::timeout(Duration::from_secs(5), event_loop.run(&context, evaluation))
        .await
        .unwrap()
        .unwrap();

    assert!(!event_loop.has_pending_tasks());
}

#[tokio::test]
async fn panicking_native_tasks_reject_instead_of_hanging() {
    let (_runtime, context, mut event_loop) = setup();
    let evaluation = evaluate(
        &context,
        r#"
            const { taskPanic } = await import('test:ops');
            let rejected = false;

            try {
                await taskPanic();
            } catch (error) {
                if (!error.message.includes('Asynchronous operation terminated')) throw error;
                rejected = true;
            }
            if (!rejected) throw new Error('panic was not propagated');
        "#,
    );

    tokio::time::timeout(Duration::from_secs(5), event_loop.run(&context, evaluation))
        .await
        .unwrap()
        .unwrap();
}

struct Dropped(Arc<AtomicBool>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn cancelling_execution_aborts_native_futures_and_ignores_their_completions() {
    let (_runtime, context, mut event_loop) = setup();
    let dropped = Arc::new(AtomicBool::new(false));
    let guard = Dropped(dropped.clone());

    context.with(|ctx| {
        let promise = EventLoop::spawn_op(&ctx, async move {
            let _guard = guard;
            std::future::pending::<Result<(), String>>().await
        })
        .unwrap();
        ctx.globals().set("pendingOp", promise).unwrap();
    });

    let evaluation = evaluate(&context, "await pendingOp;");
    let result = tokio::time::timeout(
        Duration::from_millis(20),
        event_loop.run(&context, evaluation),
    )
    .await;

    assert!(result.is_err());
    assert!(!event_loop.has_pending_tasks());

    tokio::task::yield_now().await;

    assert!(dropped.load(Ordering::SeqCst));

    let evaluation = context.with(|ctx| {
        let promise = Module::evaluate(
            ctx.clone(),
            "next",
            r#"
                const { double } = await import('test:ops');

                if ((await double(21)) !== 42) throw new Error('stale completion');
            "#,
        )
        .unwrap();
        Persistent::save(&ctx, promise)
    });
    event_loop.run(&context, evaluation).await.unwrap();
}

#[tokio::test]
async fn unhandled_native_failure_is_tracked_without_an_await() {
    let (_runtime, context, mut event_loop) = setup();
    let evaluation = evaluate(
        &context,
        r#"
            const { fail } = await import('test:ops');

            fail();
        "#,
    );
    let result = event_loop.run(&context, evaluation).await;

    assert!(
        matches!(result, Err(TukiError::UnhandledPromiseRejection(ref message)) if message.contains("native failure"))
    );
}
