use tuki_core::{
    Tuki,
    extension::Extension,
    op, ops,
    scheduling::TaskId,
    values::{Ctx, Function, Result},
};

/// Sends `count` numbered events, then ends.
#[op]
fn open_counter<'js>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    count: u32,
    referenced: bool,
) -> Result<TaskId> {
    ops::spawn_source(ctx, callback, referenced, move |events| async move {
        for index in 0..count {
            if !events.send(index) {
                return;
            }
        }
    })
}

/// Sends `count` events, then stays open until it is closed.
#[op]
fn open_endless<'js>(
    ctx: Ctx<'js>,
    callback: Function<'js>,
    count: u32,
    referenced: bool,
) -> Result<TaskId> {
    ops::spawn_source(ctx, callback, referenced, move |events| async move {
        for index in 0..count {
            events.send(index);
        }

        std::future::pending::<()>().await;
    })
}

#[op]
fn close(ctx: Ctx<'_>, id: TaskId) -> Result<()> {
    ops::close_source(ctx, id)
}

#[op]
fn set_referenced(ctx: Ctx<'_>, id: TaskId, referenced: bool) -> Result<()> {
    ops::set_referenced(ctx, id, referenced)
}

fn initialize(ctx: Ctx<'_>) -> Result<()> {
    let global = ctx.global()?;

    global.set("openCounter", open_counter::create(ctx)?)?;
    global.set("openEndless", open_endless::create(ctx)?)?;
    global.set("close", close::create(ctx)?)?;
    global.set("setReferenced", set_referenced::create(ctx)?)?;

    Ok(())
}

fn runtime() -> Tuki {
    Tuki::builder()
        .extension(Extension {
            initialize: Some(initialize),
            ..Extension::new("event-source-test")
        })
        .build()
        .unwrap()
}

async fn run(runtime: &mut Tuki, source: &str) -> std::result::Result<(), String> {
    runtime
        .execute_main(source, None)
        .await
        .map_err(|error| error.to_string())
}

#[tokio::test(flavor = "current_thread")]
async fn events_arrive_in_order_and_a_finished_source_lets_the_runtime_exit() {
    let mut runtime = runtime();

    run(
        &mut runtime,
        "globalThis.events = []; openCounter((value) => events.push(value), 5, true);",
    )
    .await
    .unwrap();
    run(
        &mut runtime,
        "if (events.join() !== '0,1,2,3,4') throw new Error('Received ' + events.join());",
    )
    .await
    .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn each_event_runs_its_microtasks_before_the_next_event() {
    let mut runtime = runtime();

    run(
        &mut runtime,
        r#"
        globalThis.order = [];
        openCounter((value) => {
            order.push('event ' + value);
            queueMicrotask(() => order.push('microtask ' + value));
        }, 2, true);
        "#,
    )
    .await
    .unwrap();
    run(
        &mut runtime,
        r#"
        const expected = 'event 0,microtask 0,event 1,microtask 1';
        if (order.join() !== expected) throw new Error('Received ' + order.join());
        "#,
    )
    .await
    .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn closing_a_source_discards_queued_events_and_releases_the_runtime() {
    let mut runtime = runtime();

    run(
        &mut runtime,
        r#"
        globalThis.events = [];
        const id = openEndless((value) => {
            events.push(value);
            close(id);
            close(id);
        }, 3, true);
        "#,
    )
    .await
    .unwrap();
    run(
        &mut runtime,
        "if (events.join() !== '0') throw new Error('Received ' + events.join());",
    )
    .await
    .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn unreferenced_sources_do_not_keep_the_runtime_alive() {
    let mut runtime = runtime();

    run(&mut runtime, "openEndless(() => {}, 0, false);")
        .await
        .unwrap();
    run(
        &mut runtime,
        "const id = openEndless(() => {}, 0, true); setReferenced(id, false);",
    )
    .await
    .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn a_throwing_callback_reports_an_uncaught_exception() {
    let mut runtime = runtime();
    let error = run(
        &mut runtime,
        "openCounter(() => { throw new Error('callback failed'); }, 1, true);",
    )
    .await
    .unwrap_err();

    assert!(error.contains("callback failed"), "{error}");
}

#[tokio::test(flavor = "current_thread")]
async fn dropping_the_runtime_cancels_an_open_source() {
    let mut runtime = runtime();

    run(
        &mut runtime,
        "globalThis.id = openEndless(() => {}, 1, true); setReferenced(id, false);",
    )
    .await
    .unwrap();

    drop(runtime);
}
