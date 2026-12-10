use std::{
    cell::RefCell,
    collections::HashMap,
    rc::{Rc, Weak},
    time::Duration,
};

use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Exception, Function, JsLifetime, Persistent, Promise,
};

use tokio::{
    sync::mpsc,
    task::JoinHandle,
    time::{Instant, sleep_until},
};

use crate::{error::TukiError, types::Result};

pub type TaskId = u32;

enum Task {
    Timer(TaskId),
}

struct PendingTask {
    callback: Persistent<Function<'static>>,
    handle: JoinHandle<()>,
}

struct State {
    next_id: TaskId,
    pending: HashMap<TaskId, PendingTask>,
    tx: mpsc::UnboundedSender<Task>,
}

// Non-owning access to the event loop from native ops.
struct StateHandle(Weak<RefCell<State>>);

// SAFETY: StateHandle has no context-scoped 'js lifetime.
// Persistent JS values are owned by the event loop.
unsafe impl<'js> JsLifetime<'js> for StateHandle {
    type Changed<'to> = Self;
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
            })),
            rx,
        }
    }

    pub fn install(&self, ctx: &Ctx<'_>) -> rquickjs::Result<()> {
        ctx.store_userdata(StateHandle(Rc::downgrade(&self.state)))?;

        Ok(())
    }

    fn get_state(ctx: &Ctx<'_>) -> rquickjs::Result<Rc<RefCell<State>>> {
        ctx.userdata::<StateHandle>()
            .and_then(|handle| handle.0.upgrade())
            .ok_or_else(|| Exception::throw_message(ctx, "Event loop is unavailable"))
    }

    pub fn has_pending_tasks(&self) -> bool {
        !self.state.borrow().pending.is_empty()
    }

    pub fn schedule_timer<'js>(
        ctx: &Ctx<'js>,
        callback: Function<'js>,
        delay: u32,
    ) -> rquickjs::Result<TaskId> {
        let handle = tokio::runtime::Handle::try_current()
            .map_err(|_| Exception::throw_message(ctx, "No active Tokio runtime"))?;

        let state = Self::get_state(ctx)?;
        let mut state = state.borrow_mut();

        let id = state
            .next_id
            .checked_add(1)
            .ok_or_else(|| Exception::throw_message(ctx, "Task ID limit reached"))?;

        state.next_id = id;

        let tx = state.tx.clone();

        let deadline = Instant::now() + Duration::from_millis(delay as u64);

        let handle = handle.spawn(async move {
            sleep_until(deadline).await;

            let _ = tx.send(Task::Timer(id));
        });

        state.pending.insert(
            id,
            PendingTask {
                callback: Persistent::save(ctx, callback),
                handle,
            },
        );

        Ok(id)
    }

    pub fn cancel_timer(ctx: &Ctx<'_>, id: TaskId) -> rquickjs::Result<()> {
        let state = Self::get_state(ctx)?;

        let task = state.borrow_mut().pending.remove(&id);

        if let Some(task) = task {
            task.handle.abort();
        }

        Ok(())
    }

    pub fn cancel_all(&self) {
        for (_, task) in self.state.borrow_mut().pending.drain() {
            task.handle.abort();
        }
    }

    fn dispatch(&self, ctx: &Ctx<'_>, task: Task) -> Result<()> {
        match task {
            Task::Timer(id) => {
                let pending = self.state.borrow_mut().pending.remove(&id);

                if let Some(pending) = pending {
                    let callback = pending.callback.restore(ctx)?;

                    callback.call::<_, ()>(()).catch(ctx)?;
                }
            }
        }

        Ok(())
    }

    pub async fn run(
        &mut self,
        context: &Context,
        evaluation: Persistent<Promise<'static>>,
    ) -> Result<()> {
        let mut main_completed = false;

        loop {
            context.with(|ctx| -> Result<()> {
                drain_microtasks(&ctx)?;

                if !main_completed {
                    let promise = evaluation.clone().restore(&ctx)?;

                    if let Some(result) = promise.result::<()>() {
                        result.catch(&ctx)?;

                        main_completed = true;
                    }
                }

                Ok(())
            })?;

            if !self.has_pending_tasks() {
                return if main_completed {
                    Ok(())
                } else {
                    Err(TukiError::UnsettledTopLevelAwait)
                };
            }

            let task = self.rx.recv().await.ok_or(TukiError::EventLoopClosed)?;

            context.with(|ctx| self.dispatch(&ctx, task))?;
        }
    }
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
