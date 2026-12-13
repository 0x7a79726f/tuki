//! Thread-safe functions: synchronized native queue, owner-thread JS dispatch.

use super::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Condvar, Mutex, OnceLock},
    thread::{self, ThreadId},
};
use tokio::sync::Notify;
use tuki_core::{ops, scheduling};

type CallJs = unsafe extern "C" fn(Handle, Handle, Handle, Handle);
type Finalize = unsafe extern "C" fn(Handle, Handle, Handle);
const QUEUE_FULL: Status = 15;
const CLOSING: Status = 16;
const WOULD_DEADLOCK: Status = 21;

struct QueueState {
    threads: usize,
    abort: bool,
    items: VecDeque<usize>,
}

struct Queue {
    state: Mutex<QueueState>,
    available: Condvar,
    notify: Notify,
    max_size: usize,
    owner: ThreadId,
    context: usize,
}

enum Event {
    Item(usize),
    Abort(usize),
    Close,
    Empty,
}

impl Queue {
    fn call(&self, data: usize, blocking: bool) -> Status {
        let mut state = self.state.lock().unwrap();
        loop {
            if state.abort || state.threads == 0 {
                return CLOSING;
            }
            if self.max_size == 0 || state.items.len() < self.max_size {
                break;
            }
            if !blocking {
                return QUEUE_FULL;
            }
            if thread::current().id() == self.owner {
                return WOULD_DEADLOCK;
            }
            state = self.available.wait(state).unwrap();
        }
        state.items.push_back(data);
        drop(state);
        self.notify.notify_one();
        OK
    }

    fn acquire(&self) -> Status {
        let mut state = self.state.lock().unwrap();
        if state.abort || state.threads == 0 {
            return CLOSING;
        }
        let Some(threads) = state.threads.checked_add(1) else {
            return FAILURE;
        };
        state.threads = threads;
        OK
    }

    fn release(&self, abort: bool) -> Status {
        let mut state = self.state.lock().unwrap();
        if state.threads == 0 {
            return CLOSING;
        }
        state.threads -= 1;
        if abort {
            state.abort = true;
        }
        drop(state);
        self.available.notify_all();
        self.notify.notify_one();
        OK
    }

    fn abort(&self) {
        self.state.lock().unwrap().abort = true;
        self.available.notify_all();
        self.notify.notify_one();
    }

    fn next(&self) -> Event {
        let mut state = self.state.lock().unwrap();
        if let Some(data) = state.items.pop_front() {
            let abort = state.abort;
            self.available.notify_one();
            if abort {
                Event::Abort(data)
            } else {
                Event::Item(data)
            }
        } else if state.abort || state.threads == 0 {
            Event::Close
        } else {
            Event::Empty
        }
    }

    async fn wait(&self) {
        loop {
            let ready = {
                let state = self.state.lock().unwrap();
                state.abort || state.threads == 0 || !state.items.is_empty()
            };
            if ready {
                return;
            }
            self.notify.notified().await;
        }
    }
}

fn registry() -> &'static Mutex<HashMap<NonZeroUsize, Arc<Queue>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<NonZeroUsize, Arc<Queue>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lookup(handle: Handle) -> Option<Arc<Queue>> {
    registry()
        .lock()
        .unwrap()
        .get(&NonZeroUsize::new(handle.addr())?)
        .cloned()
}

pub(super) struct ThreadsafeOwner {
    id: NonZeroUsize,
    queue: Arc<Queue>,
    callback: Option<Persistent>,
    call_js: Option<CallJs>,
    finalize: Option<Finalize>,
    finalize_data: Handle,
    referenced: Cell<bool>,
    task: Cell<Option<scheduling::TaskId>>,
    closed: Cell<bool>,
    _resource: Option<Persistent>,
    _name: Persistent,
}

fn discard(owner: &ThreadsafeOwner, data: usize) {
    if let Some(call_js) = owner.call_js {
        // The null env and JS callback indicate that only native data cleanup is possible.
        unsafe {
            call_js(
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::with_exposed_provenance_mut(owner.queue.context),
                ptr::with_exposed_provenance_mut(data),
            );
        }
    }
}

fn close(env: &Rc<Environment>, owner: &ThreadsafeOwner, ctx: Ctx<'_>) -> Result<()> {
    if owner.closed.replace(true) {
        return Ok(());
    }
    owner.queue.abort();
    registry().lock().unwrap().remove(&owner.id);
    env.threadsafe.borrow_mut().remove(&owner.id);
    while let Event::Item(data) | Event::Abort(data) = owner.queue.next() {
        discard(owner, data);
    }
    if let Some(finalize) = owner.finalize {
        enter(env, ctx, || {
            unsafe {
                finalize(
                    env.handle(),
                    owner.finalize_data,
                    ptr::with_exposed_provenance_mut(owner.queue.context),
                );
            }
            Ok(())
        })?;
    }
    Ok(())
}

pub(super) fn begin_threadsafe_shutdown(env: &Environment) {
    for owner in env.threadsafe.borrow().values() {
        owner.queue.abort();
        registry().lock().unwrap().remove(&owner.id);
    }
}

pub(super) fn finish_threadsafe_shutdown(env: &Rc<Environment>, ctx: Ctx<'_>) -> Result<()> {
    let owners: Vec<_> = env.threadsafe.borrow().values().cloned().collect();
    let mut error = None;
    for owner in owners {
        if let Err(e) = close(env, &owner, ctx) {
            error.get_or_insert(e);
        }
    }
    error.map_or(Ok(()), Err)
}

fn dispatch(env: &Rc<Environment>, owner: &Rc<ThreadsafeOwner>, ctx: Ctx<'_>) -> Result<()> {
    owner.task.set(None);
    if env.closing.get() || owner.closed.get() {
        return Ok(());
    }
    let result = match owner.queue.next() {
        Event::Close => return close(env, owner, ctx),
        Event::Empty => Ok(()),
        Event::Abort(data) => {
            discard(owner, data);
            Ok(())
        }
        Event::Item(data) => enter(env, ctx, || {
            let callback = owner
                .callback
                .as_ref()
                .map(|cb| cb.value(ctx))
                .transpose()?;
            if let Some(call_js) = owner.call_js {
                let handle = callback
                    .map(|value| env.save(value))
                    .transpose()
                    .map_err(fail_status)?
                    .unwrap_or(ptr::null_mut());
                unsafe {
                    call_js(
                        env.handle(),
                        handle,
                        ptr::with_exposed_provenance_mut(owner.queue.context),
                        ptr::with_exposed_provenance_mut(data),
                    );
                }
            } else if let Some(function) = callback.and_then(|value| value.as_function()) {
                function.call(ctx.undefined(), &[])?;
            }
            Ok(())
        }),
    };
    // Continue dispatch even when an addon throws, then report that exception at
    // an ordinary event-loop boundary instead of an internal promise reaction.
    schedule(env, owner, ctx)?;
    if let Err(error) = result {
        let error = Persistent::save(error.into_value(ctx));
        let throw = Function::new(ctx, "nativeThreadsafeError", 0, move |args| {
            Err(Error::throw(error.value(args.ctx())?))
        })?;
        scheduling::queue_tick(ctx, throw, None)?;
    }
    Ok(())
}

fn schedule(env: &Rc<Environment>, owner: &Rc<ThreadsafeOwner>, ctx: Ctx<'_>) -> Result<()> {
    let success_env = env.clone();
    let success_owner = owner.clone();
    let success = Function::new(ctx, "nativeThreadsafeDispatch", 0, move |args| {
        dispatch(&success_env, &success_owner, args.ctx())?;
        Ok(args.ctx().undefined())
    })?;
    let failure_env = env.clone();
    let failure_owner = owner.clone();
    let failure = Function::new(ctx, "nativeThreadsafeClose", 0, move |args| {
        close(&failure_env, &failure_owner, args.ctx())?;
        Ok(args.ctx().undefined())
    })?;
    let queue = owner.queue.clone();
    let (promise, task) = ops::spawn_tracked(
        ctx,
        async move {
            queue.wait().await;
            Ok::<(), String>(())
        },
        owner.referenced.get(),
    )?;
    owner.task.set(Some(task));
    promise.observe(success, failure)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_threadsafe_function(
    env: Handle,
    func: Handle,
    resource: Handle,
    name: Handle,
    max_queue_size: usize,
    initial_thread_count: usize,
    finalize_data: Handle,
    finalize: Option<Finalize>,
    context: Handle,
    call_js: Option<CallJs>,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() || initial_thread_count == 0 || e.closing.get() {
            return Err(INVALID);
        }
        let callback = if func.is_null() {
            None
        } else {
            let value = e.value(ctx, func)?;
            if !value.is_function() {
                return Err(FUNCTION_EXPECTED);
            }
            Some(Persistent::save(value))
        };
        if callback.is_none() && call_js.is_none() {
            return Err(INVALID);
        }
        let name = e.value(ctx, name)?;
        if !name.is_string() {
            return Err(STRING_EXPECTED);
        }
        let resource = if resource.is_null() {
            None
        } else {
            Some(Persistent::save(
                e.js(e.value(ctx, resource)?.to_object())?.as_value(),
            ))
        };
        let id = allocate_id().ok_or(FAILURE)?;
        let queue = Arc::new(Queue {
            state: Mutex::new(QueueState {
                threads: initial_thread_count,
                abort: false,
                items: VecDeque::new(),
            }),
            available: Condvar::new(),
            notify: Notify::new(),
            max_size: max_queue_size,
            owner: thread::current().id(),
            context: context.expose_provenance(),
        });
        let owner = Rc::new(ThreadsafeOwner {
            id,
            queue: queue.clone(),
            callback,
            call_js,
            finalize,
            finalize_data,
            referenced: Cell::new(true),
            task: Cell::new(None),
            closed: Cell::new(false),
            _resource: resource,
            _name: Persistent::save(name),
        });
        let environment = FRAMES.with(|frames| frames.borrow().last().unwrap().env.clone());
        e.js(schedule(&environment, &owner, ctx))?;
        e.threadsafe.borrow_mut().insert(id, owner);
        registry().lock().unwrap().insert(id, queue);
        unsafe { output(result, ptr::without_provenance_mut(id.get())) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_call_threadsafe_function(
    func: Handle,
    data: Handle,
    mode: i32,
) -> Status {
    if !matches!(mode, 0 | 1) {
        return INVALID;
    }
    lookup(func).map_or(CLOSING, |queue| {
        queue.call(data.expose_provenance(), mode == 1)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_acquire_threadsafe_function(func: Handle) -> Status {
    lookup(func).map_or(CLOSING, |queue| queue.acquire())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_release_threadsafe_function(func: Handle, mode: i32) -> Status {
    if !matches!(mode, 0 | 1) {
        return INVALID;
    }
    lookup(func).map_or(CLOSING, |queue| queue.release(mode == 1))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_threadsafe_function_context(
    func: Handle,
    result: *mut Handle,
) -> Status {
    let Some(queue) = lookup(func) else {
        return CLOSING;
    };
    match unsafe { output(result, ptr::with_exposed_provenance_mut(queue.context)) } {
        Ok(()) => OK,
        Err(status) => status,
    }
}

fn set_referenced(env: Handle, func: Handle, referenced: bool) -> Status {
    active(env, true, |e, ctx| {
        let id = NonZeroUsize::new(func.addr()).ok_or(INVALID)?;
        let owner = e.threadsafe.borrow().get(&id).cloned().ok_or(INVALID)?;
        if let Some(task) = owner.task.get() {
            e.js(ops::set_referenced(ctx, task, referenced))?;
        }
        owner.referenced.set(referenced);
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_ref_threadsafe_function(env: Handle, func: Handle) -> Status {
    set_referenced(env, func, true)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_unref_threadsafe_function(env: Handle, func: Handle) -> Status {
    set_referenced(env, func, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(max_size: usize) -> Queue {
        Queue {
            state: Mutex::new(QueueState {
                threads: 1,
                abort: false,
                items: VecDeque::new(),
            }),
            available: Condvar::new(),
            notify: Notify::new(),
            max_size,
            owner: thread::current().id(),
            context: 0,
        }
    }

    #[test]
    fn bounded_queue_and_final_release() {
        let queue = queue(1);
        assert_eq!(queue.call(42, false), OK);
        assert_eq!(queue.call(43, false), QUEUE_FULL);
        assert_eq!(queue.call(43, true), WOULD_DEADLOCK);
        assert_eq!(queue.release(false), OK);
        assert_eq!(queue.call(43, false), CLOSING);
        assert!(matches!(queue.next(), Event::Item(42)));
        assert!(matches!(queue.next(), Event::Close));
    }

    #[test]
    fn abort_discards_queued_data() {
        let queue = queue(0);
        assert_eq!(queue.call(42, false), OK);
        assert_eq!(queue.release(true), OK);
        assert!(matches!(queue.next(), Event::Abort(42)));
        assert!(matches!(queue.next(), Event::Close));
    }
}
