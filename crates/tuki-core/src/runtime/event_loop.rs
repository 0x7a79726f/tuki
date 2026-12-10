use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    rc::{Rc, Weak},
    time::Duration,
};
use std::{fmt::Display, future::Future};

use rquickjs::{
    Array, CatchResultExt, CaughtError, Context, Ctx, Exception, Function, IntoJs, JsLifetime,
    Persistent, Promise, Runtime, Value,
    prelude::{Rest, This},
    qjs,
};

use tokio::{
    sync::mpsc,
    task::JoinHandle,
    time::{Instant, sleep_until},
};

use crate::{error::TukiError, types::Result};

pub type TaskId = u32;

/// How the entrypoint ran, which decides whether ticks or promise jobs run first after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryKind {
    /// ES module evaluation runs inside promise jobs, so pending jobs drain before ticks.
    Module,
    /// A CommonJS entrypoint runs synchronously, so pending ticks run before promise jobs.
    Script,
}

#[derive(Clone, Copy, Debug)]
pub enum TimerKind {
    Timeout(Duration),
    Interval(Duration),
    Immediate,
}

enum Task {
    Timer(TaskId),
    Async(TaskId, Box<dyn AsyncCompletion>),
}

enum PendingKind {
    Timer {
        callback: Persistent<Function<'static>>,
        kind: TimerKind,
    },

    Async {
        resolve: Persistent<Function<'static>>,
        reject: Persistent<Function<'static>>,
    },
}

struct PendingTask {
    kind: PendingKind,
    handle: Option<JoinHandle<()>>,
}

struct Tick {
    callback: Persistent<Function<'static>>,
    arguments: Option<Persistent<Array<'static>>>,
}

struct State {
    next_id: TaskId,
    pending: HashMap<TaskId, PendingTask>,
    tx: mpsc::UnboundedSender<Task>,
    rejections: Vec<(Persistent<Value<'static>>, Persistent<Value<'static>>)>,
    /// Callbacks that run before promise jobs at the next checkpoint. Empty unless used.
    ticks: VecDeque<Tick>,
    /// Set by an exit request. Execution stops at the next host boundary.
    exit: Option<i32>,
    exit_code: Option<i32>,
}

impl State {
    fn cancel_all(&mut self) {
        self.rejections.clear();
        self.ticks.clear();

        for (_, task) in self.pending.drain() {
            if let Some(handle) = task.handle {
                handle.abort();
            }
        }
    }
}

// Dropping the execution future must release callbacks and abort native work too.
struct RunGuard(Rc<RefCell<State>>);

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.0.borrow_mut().cancel_all();
    }
}

// Non-owning access to the event loop from native ops.
struct StateHandle(Weak<RefCell<State>>);

// SAFETY: StateHandle has no context-scoped 'js lifetime.
// Persistent JS values are owned by the event loop.
unsafe impl<'js> JsLifetime<'js> for StateHandle {
    type Changed<'to> = Self;
}

trait AsyncCompletion: Send {
    fn settle<'js>(
        self: Box<Self>,
        ctx: &Ctx<'js>,
        resolve: Function<'js>,
        reject: Function<'js>,
    ) -> rquickjs::Result<()>;
}

impl<T> AsyncCompletion for std::result::Result<T, String>
where
    T: Send + 'static + for<'js> IntoJs<'js>,
{
    fn settle<'js>(
        self: Box<Self>,
        ctx: &Ctx<'js>,
        resolve: Function<'js>,
        reject: Function<'js>,
    ) -> rquickjs::Result<()> {
        match *self {
            Ok(value) => match value.into_js(ctx) {
                Ok(value) => resolve.call::<_, ()>((value,)),

                Err(rquickjs::Error::Exception) => reject.call::<_, ()>((ctx.catch(),)),

                Err(err) => {
                    let error = Exception::from_message(ctx.clone(), &err.to_string())?;

                    reject.call::<_, ()>((error,))
                }
            },

            Err(message) => {
                let error = Exception::from_message(ctx.clone(), &message)?;

                reject.call::<_, ()>((error,))
            }
        }
    }
}

pub struct EventLoop {
    state: Rc<RefCell<State>>,
    rx: mpsc::UnboundedReceiver<Task>,
}

impl EventLoop {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::unbounded_channel();

        Self {
            state: Rc::new(RefCell::new(State {
                next_id: 0,
                pending: HashMap::new(),
                tx,
                rejections: Vec::new(),
                ticks: VecDeque::new(),
                exit: None,
                exit_code: None,
            })),
            rx,
        }
    }

    pub fn install(&self, ctx: &Ctx<'_>) -> rquickjs::Result<()> {
        ctx.store_userdata(StateHandle(Rc::downgrade(&self.state)))?;

        Ok(())
    }

    pub fn install_rejection_tracker(&self, runtime: &Runtime) {
        let state = Rc::downgrade(&self.state);

        runtime.set_host_promise_rejection_tracker(Some(Box::new(
            move |ctx, promise, reason, handled| {
                let Some(state) = state.upgrade() else {
                    return;
                };

                let promise = Persistent::save(&ctx, promise);
                let mut state = state.borrow_mut();

                if handled {
                    state.rejections.retain(|(pending, _)| *pending != promise);
                } else {
                    state
                        .rejections
                        .push((promise, Persistent::save(&ctx, reason)));
                }
            },
        )));
    }

    fn check_rejections(state: &RefCell<State>, ctx: &Ctx<'_>) -> Result<()> {
        // Formatting an Error can invoke user-defined getters and re-enter native ops.
        let rejections = std::mem::take(&mut state.borrow_mut().rejections);

        if let Some((_, reason)) = rejections.into_iter().next() {
            let reason = reason.restore(ctx)?;
            let error = CaughtError::from_error(ctx, ctx.throw(reason));
            let message = error.to_string();

            // A throwing message/stack getter must not leave a pending exception behind.
            ctx.catch();

            return Err(TukiError::UnhandledPromiseRejection(message));
        }

        Ok(())
    }

    fn get_state(ctx: &Ctx<'_>) -> rquickjs::Result<Rc<RefCell<State>>> {
        ctx.userdata::<StateHandle>()
            .and_then(|handle| handle.0.upgrade())
            .ok_or_else(|| Exception::throw_message(ctx, "Event loop is unavailable"))
    }

    pub fn queue_tick<'js>(
        ctx: &Ctx<'js>,
        callback: Function<'js>,
        arguments: Option<Array<'js>>,
    ) -> rquickjs::Result<()> {
        let tick = Tick {
            callback: Persistent::save(ctx, callback),
            arguments: arguments.map(|arguments| Persistent::save(ctx, arguments)),
        };

        Self::get_state(ctx)?.borrow_mut().ticks.push_back(tick);

        Ok(())
    }

    fn run_ticks(state: &RefCell<State>, ctx: &Ctx<'_>) -> Result<()> {
        loop {
            // Release the borrow before the callback, which may queue more ticks.
            let tick = {
                let mut state = state.borrow_mut();

                if state.exit.is_some() {
                    return Ok(());
                }

                state.ticks.pop_front()
            };
            let Some(tick) = tick else {
                return Ok(());
            };
            let callback = tick.callback.restore(ctx)?;

            match tick.arguments {
                None => callback.call::<_, ()>(()).catch(ctx)?,
                Some(arguments) => {
                    let arguments = arguments
                        .restore(ctx)?
                        .iter::<Value>()
                        .collect::<rquickjs::Result<Vec<_>>>()?;

                    callback.call::<_, ()>((Rest(arguments),)).catch(ctx)?;
                }
            }
        }
    }

    /// Run ticks, then promise jobs, until neither queue has work. Promise jobs can
    /// queue ticks, and ticks can queue promise jobs.
    fn checkpoint(state: &RefCell<State>, ctx: &Ctx<'_>) -> Result<()> {
        loop {
            Self::run_ticks(state, ctx)?;

            // Work queued before an exit request must not run after it.
            if state.borrow().exit.is_some() {
                return Ok(());
            }

            drain_microtasks(ctx)?;

            let state = state.borrow();

            if state.ticks.is_empty() || state.exit.is_some() {
                return Ok(());
            }
        }
    }

    /// Stop the current execution with `code`. The returned error is uncatchable, so
    /// JavaScript `catch` and `finally` blocks cannot intercept it.
    pub fn request_exit(ctx: &Ctx<'_>, code: i32) -> rquickjs::Error {
        let state = match Self::get_state(ctx) {
            Ok(state) => state,
            Err(error) => return error,
        };

        state.borrow_mut().exit = Some(code);

        let error = match Exception::from_message(ctx.clone(), "Runtime exit requested") {
            Ok(error) => error.into_value(),
            Err(error) => return error,
        };

        // SAFETY: The error object belongs to this context. QuickJS only reads its
        // class and sets a flag that excludes it from catch handlers.
        unsafe {
            qjs::JS_SetUncatchableError(ctx.as_raw().as_ptr(), error.as_raw());
        }

        ctx.throw(error)
    }

    pub fn set_exit_code(ctx: &Ctx<'_>, code: Option<i32>) -> rquickjs::Result<()> {
        Self::get_state(ctx)?.borrow_mut().exit_code = code;

        Ok(())
    }

    pub fn exit_code(&self) -> Option<i32> {
        self.state.borrow().exit_code
    }

    /// The pending exit request, if any. Clears it so the runtime can execute again.
    pub(crate) fn take_exit(&self) -> Option<i32> {
        self.state.borrow_mut().exit.take()
    }

    fn exit_requested(&self) -> Option<i32> {
        self.state.borrow().exit
    }

    pub fn has_pending_tasks(&self) -> bool {
        !self.state.borrow().pending.is_empty()
    }

    pub fn schedule_timer<'js>(
        ctx: &Ctx<'js>,
        callback: Function<'js>,
        kind: TimerKind,
    ) -> rquickjs::Result<TaskId> {
        let state = Self::get_state(ctx)?;
        let mut state = state.borrow_mut();

        let id = state
            .next_id
            .checked_add(1)
            .ok_or_else(|| Exception::throw_message(ctx, "Task ID limit reached"))?;

        state.next_id = id;

        let handle = match kind {
            TimerKind::Timeout(delay) | TimerKind::Interval(delay) => {
                Some(spawn_timer(ctx, state.tx.clone(), id, delay)?)
            }

            TimerKind::Immediate => {
                state
                    .tx
                    .send(Task::Timer(id))
                    .map_err(|_| Exception::throw_message(ctx, "Event loop is closed"))?;

                None
            }
        };

        state.pending.insert(
            id,
            PendingTask {
                kind: PendingKind::Timer {
                    callback: Persistent::save(ctx, callback),
                    kind,
                },
                handle,
            },
        );

        Ok(id)
    }

    pub fn cancel_timer(ctx: &Ctx<'_>, id: TaskId, immediate: bool) -> rquickjs::Result<()> {
        let state = Self::get_state(ctx)?;
        let mut state = state.borrow_mut();

        let should_cancel = match state.pending.get(&id) {
            Some(PendingTask {
                kind: PendingKind::Timer { kind, .. },
                ..
            }) => matches!(kind, TimerKind::Immediate) == immediate,

            _ => false,
        };

        if should_cancel
            && let Some(task) = state.pending.remove(&id)
            && let Some(handle) = task.handle
        {
            handle.abort();
        }

        Ok(())
    }

    pub fn cancel_all(&self) {
        self.state.borrow_mut().cancel_all();
    }

    fn dispatch(&self, ctx: &Ctx<'_>, task: Task) -> Result<()> {
        let id = match &task {
            Task::Timer(id) => *id,
            Task::Async(id, _) => *id,
        };

        let pending = self.state.borrow_mut().pending.remove(&id);

        let Some(pending) = pending else {
            return Ok(());
        };

        match (task, pending.kind) {
            (Task::Timer(_), PendingKind::Timer { callback, kind }) => {
                if let TimerKind::Interval(delay) = kind {
                    let mut state = self.state.borrow_mut();

                    let handle = spawn_timer(ctx, state.tx.clone(), id, delay)?;

                    state.pending.insert(
                        id,
                        PendingTask {
                            kind: PendingKind::Timer {
                                callback: callback.clone(),
                                kind,
                            },
                            handle: Some(handle),
                        },
                    );
                }

                let callback = callback.restore(ctx)?;

                callback.call::<_, ()>((This(ctx.globals()),)).catch(ctx)?;
            }

            (Task::Async(_, completion), PendingKind::Async { resolve, reject }) => {
                let resolve = resolve.restore(ctx)?;
                let reject = reject.restore(ctx)?;

                completion.settle(ctx, resolve, reject).catch(ctx)?;
            }

            _ => unreachable!("Task kind mismatch"),
        }

        Ok(())
    }

    pub async fn run(
        &mut self,
        context: &Context,
        evaluation: Persistent<Promise<'static>>,
    ) -> Result<()> {
        self.run_entry(context, evaluation, EntryKind::Module).await
    }

    pub async fn run_entry(
        &mut self,
        context: &Context,
        evaluation: Persistent<Promise<'static>>,
        entry: EntryKind,
    ) -> Result<()> {
        let result = self.run_tasks(context, evaluation, entry).await;

        // An exit request replaces whichever error unwound the execution.
        match self.take_exit() {
            Some(code) => Err(TukiError::Exit(code)),
            None => result,
        }
    }

    async fn run_tasks(
        &mut self,
        context: &Context,
        evaluation: Persistent<Promise<'static>>,
        entry: EntryKind,
    ) -> Result<()> {
        const BATCH_SIZE: usize = 256;

        let guard = RunGuard(self.state.clone());
        let mut main_completed = false;

        let mut checkpoint = |ctx: &Ctx<'_>| -> Result<()> {
            Self::checkpoint(&guard.0, ctx)?;

            if !main_completed {
                let promise = evaluation.clone().restore(ctx)?;

                if let Some(result) = promise.result::<()>() {
                    result.catch(ctx)?;
                    main_completed = true;
                }
            }

            Self::check_rejections(&guard.0, ctx)
        };

        context.with(|ctx| {
            if entry == EntryKind::Module {
                drain_microtasks(&ctx)?;
            }

            checkpoint(&ctx)
        })?;

        while self.has_pending_tasks() && self.exit_requested().is_none() {
            let first = self.rx.recv().await.ok_or(TukiError::EventLoopClosed)?;

            let processed = context.with(|ctx| -> Result<usize> {
                let mut task = first;
                let mut processed = 0;

                loop {
                    self.dispatch(&ctx, task)?;
                    checkpoint(&ctx)?;

                    processed += 1;

                    if processed == BATCH_SIZE
                        || !self.has_pending_tasks()
                        || self.exit_requested().is_some()
                    {
                        break;
                    }

                    match self.rx.try_recv() {
                        Ok(next) => task = next,
                        Err(_) => break,
                    }
                }

                Ok(processed)
            })?;

            if processed == BATCH_SIZE {
                tokio::task::yield_now().await;
            }
        }

        if main_completed || self.exit_requested().is_some() {
            Ok(())
        } else {
            Err(TukiError::UnsettledTopLevelAwait)
        }
    }

    pub fn spawn_op<'js, F, T, E>(ctx: &Ctx<'js>, future: F) -> rquickjs::Result<Promise<'js>>
    where
        F: Future<Output = std::result::Result<T, E>> + Send + 'static,
        T: Send + 'static + for<'a> IntoJs<'a>,
        E: Display + Send + 'static,
    {
        let runtime = tokio::runtime::Handle::try_current()
            .map_err(|_| Exception::throw_message(ctx, "No active Tokio runtime"))?;

        let state = Self::get_state(ctx)?;

        let (promise, resolve, reject) = Promise::new(ctx)?;

        let mut state = state.borrow_mut();

        let id = state
            .next_id
            .checked_add(1)
            .ok_or_else(|| Exception::throw_message(ctx, "Task ID limit reached"))?;

        state.next_id = id;

        let guard = CompletionGuard {
            id,
            tx: state.tx.clone(),
            completed: false,
        };

        let handle = runtime.spawn(async move {
            let result = future.await.map_err(|err| err.to_string());

            guard.complete(Box::new(result));
        });

        state.pending.insert(
            id,
            PendingTask {
                kind: PendingKind::Async {
                    resolve: Persistent::save(ctx, resolve),
                    reject: Persistent::save(ctx, reject),
                },
                handle: Some(handle),
            },
        );

        Ok(promise)
    }
}

impl Default for EventLoop {
    fn default() -> Self {
        Self::new()
    }
}

fn spawn_timer(
    ctx: &Ctx<'_>,
    tx: mpsc::UnboundedSender<Task>,
    id: TaskId,
    delay: Duration,
) -> rquickjs::Result<JoinHandle<()>> {
    let runtime = tokio::runtime::Handle::try_current()
        .map_err(|_| Exception::throw_message(ctx, "No active Tokio runtime"))?;

    let deadline = Instant::now() + delay;

    Ok(runtime.spawn(async move {
        sleep_until(deadline).await;

        let _ = tx.send(Task::Timer(id));
    }))
}

fn drain_microtasks(ctx: &Ctx<'_>) -> Result<()> {
    if let Err(job_error) = ctx.drain_jobs() {
        let value = job_error.into_value(ctx)?;
        let error = ctx.throw(value);

        return Err(CaughtError::from_error(ctx, error).into());
    }

    Ok(())
}

impl Drop for EventLoop {
    fn drop(&mut self) {
        self.cancel_all();
    }
}

struct CompletionGuard {
    id: TaskId,
    tx: mpsc::UnboundedSender<Task>,
    completed: bool,
}

impl CompletionGuard {
    fn complete(mut self, result: Box<dyn AsyncCompletion>) {
        self.completed = true;

        let _ = self.tx.send(Task::Async(self.id, result));
    }
}

impl Drop for CompletionGuard {
    fn drop(&mut self) {
        if !self.completed {
            let result: std::result::Result<(), String> =
                Err("Asynchronous operation terminated".into());

            let _ = self.tx.send(Task::Async(self.id, Box::new(result)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recurring_timers_do_not_accumulate_completions_before_dispatch() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        let mut event_loop = EventLoop::new();
        let id = context.with(|ctx| {
            event_loop.install(&ctx).unwrap();
            let callback = Function::new(ctx.clone(), || ()).unwrap();

            EventLoop::schedule_timer(
                &ctx,
                callback,
                TimerKind::Interval(Duration::from_millis(1)),
            )
            .unwrap()
        });
        let completion = tokio::time::timeout(Duration::from_secs(5), event_loop.rx.recv())
            .await
            .unwrap()
            .unwrap();

        // An interval is rearmed by dispatch, so blocked JS cannot build a timer backlog.
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(event_loop.rx.is_empty());

        context.with(|ctx| {
            EventLoop::cancel_timer(&ctx, id, false).unwrap();
            event_loop.dispatch(&ctx, completion).unwrap();
        });
        assert!(!event_loop.has_pending_tasks());
    }
}
