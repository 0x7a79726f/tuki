//! Node-API work items run native execute callbacks on Tokio's blocking pool.
//! Only plain native pointers are sent to workers; completion runs on the VM thread.

use super::*;
use std::sync::{Arc, Condvar, Mutex};
use tuki_core::{ops, scheduling};

type Execute = unsafe extern "C" fn(Handle, Handle);
type Complete = unsafe extern "C" fn(Handle, Status, Handle);
const CANCELLED: Status = 11;

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Idle,
    Queued,
    Running,
    Done,
    Cancelled,
}

struct Worker {
    state: Mutex<State>,
    done: Condvar,
    env: usize,
    data: usize,
    execute: Execute,
}

impl Worker {
    fn run(&self) -> Status {
        {
            let mut state = self.state.lock().unwrap();
            if *state != State::Queued {
                return CANCELLED;
            }
            *state = State::Running;
        }
        // SAFETY: the addon owns the data until completion or environment shutdown.
        // execute is not allowed to call any VM-thread-only Node-API functions.
        unsafe {
            (self.execute)(
                ptr::without_provenance_mut(self.env),
                ptr::with_exposed_provenance_mut(self.data),
            );
        }
        *self.state.lock().unwrap() = State::Done;
        self.done.notify_all();
        OK
    }

    fn cancel(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        if *state != State::Queued {
            return false;
        }
        *state = State::Cancelled;
        true
    }

    fn stop(&self) {
        let mut state = self.state.lock().unwrap();
        if *state == State::Queued {
            *state = State::Cancelled;
        }
        // Do not free addon data while an uncancellable blocking callback is
        // still executing. A native addon can block process teardown in Node too.
        while *state == State::Running {
            state = self.done.wait(state).unwrap();
        }
    }
}

pub(super) struct AsyncWork {
    worker: Arc<Worker>,
    complete: Option<Complete>,
    queued: Cell<bool>,
    context: ops::AsyncContextSnapshot,
    // Hold the resource across asynchronous execution.
    _resource: Persistent,
    _name: String,
}

pub(super) fn shutdown_async_work(env: &Environment) {
    let works = std::mem::take(&mut *env.works.borrow_mut());
    for work in works.into_values() {
        work.worker.stop();
    }
}

fn finish<'js>(
    env: &Rc<Environment>,
    work: &Rc<AsyncWork>,
    ctx: Ctx<'js>,
    status: Status,
) -> Result<Value<'js>> {
    work.queued.set(false);
    if env.closing.get() {
        return Ok(ctx.undefined());
    }
    if let Some(complete) = work.complete {
        let result = ops::with_async_context(ctx, &work.context, || {
            enter(env, ctx, || {
                // SAFETY: registration guarantees that complete is a valid callback
                // and the data has not been deleted while the work is queued.
                unsafe {
                    complete(
                        env.handle(),
                        status,
                        ptr::with_exposed_provenance_mut(work.worker.data),
                    );
                }
                Ok(())
            })
        });
        if let Err(error) = result {
            // A completion exception is an uncaught exception, not an
            // unobserved internal promise reaction.
            queue_uncaught_exception(ctx, error.into_value(ctx))?;
        }
    }
    Ok(ctx.undefined())
}

/// Report `error` through the runtime's uncaught exception handling on the next tick, so
/// `process.on('uncaughtException')` observes it and an unhandled error ends the process.
pub(super) fn queue_uncaught_exception<'js>(ctx: Ctx<'js>, error: Value<'js>) -> Result<()> {
    let error = Persistent::save(error);
    let throw = Function::new(ctx, "nativeUncaughtException", 0, move |args| {
        Err(Error::throw(error.value(args.ctx())?))
    })?;

    scheduling::queue_tick(ctx, throw, None)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_async_work(
    env: Handle,
    resource: Handle,
    name: Handle,
    execute: Option<Execute>,
    complete: Option<Complete>,
    data: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() || e.closing.get() {
            return Err(INVALID);
        }
        let execute = execute.ok_or(INVALID)?;
        let resource = if resource.is_null() {
            Persistent::save(e.js(Object::new(ctx))?.as_value())
        } else {
            Persistent::save(e.js(e.value(ctx, resource)?.to_object())?.as_value())
        };
        // Node-API coerces the resource name using ToString. In particular,
        // napi-rs AsyncTask passes JavaScript undefined, not a string.
        let name = e.js(e.value(ctx, name)?.to_string())?;
        let id = allocate_id().ok_or(FAILURE)?;
        let work = Rc::new(AsyncWork {
            worker: Arc::new(Worker {
                state: Mutex::new(State::Idle),
                done: Condvar::new(),
                env: e.id.get(),
                data: data.expose_provenance(),
                execute,
            }),
            complete,
            queued: Cell::new(false),
            context: e.js(ops::capture_async_context(ctx))?,
            _resource: resource,
            _name: name,
        });
        e.works.borrow_mut().insert(id, work);
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_queue_async_work(env: Handle, work: Handle) -> Status {
    active(env, false, |e, ctx| {
        if e.closing.get() {
            return Err(16);
        }
        let id = NonZeroUsize::new(work.addr()).ok_or(INVALID)?;
        let work = e.works.borrow().get(&id).cloned().ok_or(INVALID)?;
        if work.queued.get() {
            return Err(FAILURE);
        }
        let owner = FRAMES.with(|f| f.borrow().last().unwrap().env.clone());
        let success_env = owner.clone();
        let success_work = work.clone();
        let success = e.js(Function::new(ctx, "nativeAsyncComplete", 1, move |args| {
            let status = args.get(0).as_number().unwrap_or(f64::from(FAILURE)) as Status;
            finish(&success_env, &success_work, args.ctx(), status)
        }))?;
        let failure_work = work.clone();
        let failure = e.js(Function::new(ctx, "nativeAsyncFailure", 1, move |args| {
            finish(&owner, &failure_work, args.ctx(), FAILURE)
        }))?;
        work.queued.set(true);
        *work.worker.state.lock().unwrap() = State::Queued;
        let worker = work.worker.clone();
        let promise = match ops::spawn(ctx, async move {
            tokio::task::spawn_blocking(move || worker.run())
                .await
                .map_err(|error| error.to_string())
        }) {
            Ok(promise) => promise,
            Err(error) => {
                work.queued.set(false);
                work.worker.cancel();
                return e.js::<()>(Err(error));
            }
        };
        e.js(promise.observe(success, failure))
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_cancel_async_work(env: Handle, work: Handle) -> Status {
    active(env, false, |e, _ctx| {
        let id = NonZeroUsize::new(work.addr()).ok_or(INVALID)?;
        let work = e.works.borrow().get(&id).cloned().ok_or(INVALID)?;
        if !work.queued.get() || !work.worker.cancel() {
            return Err(FAILURE);
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_delete_async_work(env: Handle, work: Handle) -> Status {
    active(env, true, |e, _ctx| {
        let id = NonZeroUsize::new(work.addr()).ok_or(INVALID)?;
        let mut works = e.works.borrow_mut();
        let work = works.get(&id).ok_or(INVALID)?;
        if work.queued.get() {
            return Err(FAILURE);
        }
        works.remove(&id);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe extern "C" fn execute(_env: Handle, data: Handle) {
        let value = unsafe { &*data.cast::<std::sync::atomic::AtomicUsize>() };
        value.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    #[test]
    fn cancelled_worker_never_runs_native_code() {
        let value = std::sync::atomic::AtomicUsize::new(0);
        let worker = Worker {
            state: Mutex::new(State::Queued),
            done: Condvar::new(),
            env: 1,
            data: ptr::from_ref(&value).expose_provenance(),
            execute,
        };
        assert!(worker.cancel());
        assert_eq!(worker.run(), CANCELLED);
        assert_eq!(value.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[test]
    fn completed_worker_cannot_be_cancelled() {
        let value = std::sync::atomic::AtomicUsize::new(0);
        let worker = Worker {
            state: Mutex::new(State::Queued),
            done: Condvar::new(),
            env: 1,
            data: ptr::from_ref(&value).expose_provenance(),
            execute,
        };
        assert_eq!(worker.run(), OK);
        assert!(!worker.cancel());
        assert_eq!(value.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
