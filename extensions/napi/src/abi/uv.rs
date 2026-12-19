//! A subset of libuv's addon ABI. The public C handle prefix lives in addon-owned
//! memory; all scheduling state belongs to the Tuki runtime. No libuv loop is run.

use super::*;
use std::{
    cell::UnsafeCell,
    collections::HashMap,
    rc::Weak,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;
use tuki_core::{ops, scheduling, state};

const UV_ASYNC: i32 = 1;
const UV_HANDLE: i32 = 5;
const UV_TIMER: i32 = 13;
#[cfg(unix)]
const UV_EINVAL: i32 = -22;
#[cfg(windows)]
const UV_EINVAL: i32 = -4071;

type UvCallback = unsafe extern "C" fn(Handle);
type UvResult<T> = std::result::Result<T, i32>;

// uv.h's UV_HANDLE_FIELDS starts with these members on Unix and Windows.
// Do not read or write the private portion of the addon's struct.
#[repr(C)]
struct HandlePrefix {
    data: Handle,
    loop_handle: Handle,
    kind: i32,
}

#[repr(C)]
pub(super) struct UvLoop {
    // uv_loop_t has a public data pointer as its first member. The rest of
    // this object is private to Tuki and is not a native libuv struct.
    data: UnsafeCell<Handle>,
    handles: RefCell<HashMap<usize, Rc<UvHandle>>>,
    now: Cell<u64>,
}

impl UvLoop {
    pub(super) fn handle(&self) -> Handle {
        ptr::from_ref(self).cast_mut().cast()
    }

    pub(super) fn update_time(&self) {
        self.now.set(uv_hrtime() / 1_000_000);
    }
}

struct AsyncSignal {
    pending: AtomicBool,
    closed: AtomicBool,
    notify: Notify,
}

impl AsyncSignal {
    fn new() -> Self {
        Self {
            pending: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    fn send(&self) -> i32 {
        if self.closed.load(Ordering::Acquire) {
            return UV_EINVAL;
        }
        // Keep at most one event in the completion queue. Clear pending on
        // the owner thread immediately before dispatching the callback.
        if !self.pending.swap(true, Ordering::AcqRel) {
            self.notify.notify_one();
        }
        0
    }
}

// Only the send signal is shared with native worker threads. No C pointers,
// JS values, environments or owner-thread scheduler state cross this boundary.
fn signals() -> &'static Mutex<HashMap<usize, Arc<AsyncSignal>>> {
    static SIGNALS: OnceLock<Mutex<HashMap<usize, Arc<AsyncSignal>>>> = OnceLock::new();
    SIGNALS.get_or_init(|| Mutex::new(HashMap::new()))
}

enum Kind {
    Async(Arc<AsyncSignal>),
    Timer,
}

struct UvHandle {
    address: Handle,
    owner: Weak<Environment>,
    kind: Kind,
    callback: Cell<Option<UvCallback>>,
    close_callback: Cell<Option<UvCallback>>,
    task: Cell<Option<scheduling::TaskId>>,
    referenced: Cell<bool>,
    closing: Cell<bool>,
    repeat: Cell<u64>,
    deadline: Cell<u64>,
}

impl UvHandle {
    fn new(address: Handle, owner: &Rc<Environment>, kind: Kind) -> Rc<Self> {
        Rc::new(Self {
            address,
            owner: Rc::downgrade(owner),
            kind,
            callback: Cell::new(None),
            close_callback: Cell::new(None),
            task: Cell::new(None),
            referenced: Cell::new(true),
            closing: Cell::new(false),
            repeat: Cell::new(0),
            deadline: Cell::new(0),
        })
    }

    fn close_signal(&self) {
        if let Kind::Async(signal) = &self.kind {
            signal.closed.store(true, Ordering::Release);
            let mut signals = signals().lock().unwrap_or_else(|error| error.into_inner());
            if signals
                .get(&self.address.addr())
                .is_some_and(|registered| Arc::ptr_eq(registered, signal))
            {
                signals.remove(&self.address.addr());
            }
        }
    }
}

impl Drop for UvLoop {
    fn drop(&mut self) {
        for handle in self.handles.get_mut().values() {
            handle.close_signal();
        }
    }
}

#[derive(Default)]
struct RuntimeUvLoop(RefCell<Option<Rc<UvLoop>>>);

pub(super) fn initialize_uv_loop(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |s| {
        s.insert(RuntimeUvLoop::default())?;
        Ok(())
    })
}

pub(super) fn runtime_uv_loop(ctx: Ctx<'_>) -> Result<Rc<UvLoop>> {
    state::with_state(ctx, |s| {
        let slot = s.get::<RuntimeUvLoop>()?;
        let mut slot = slot.0.borrow_mut();
        Ok(slot
            .get_or_insert_with(|| {
                Rc::new(UvLoop {
                    data: UnsafeCell::new(ptr::null_mut()),
                    handles: RefCell::default(),
                    now: Cell::new(uv_hrtime() / 1_000_000),
                })
            })
            .clone())
    })
}

// Every owner-thread operation takes its runtime from an active native frame.
// As in Node-API, the frame's Ctx remains live until the native call returns.
fn current<T>(f: impl for<'js> FnOnce(&Rc<Environment>, Ctx<'js>) -> T) -> Option<T> {
    let (env, context) = FRAMES.with(|frames| {
        let frames = frames.borrow();
        let frame = frames.last()?;
        Some((frame.env.clone(), frame.context))
    })?;
    // SAFETY: enter() keeps the frame and context alive on this thread.
    let ctx = unsafe { *context.cast::<Ctx<'_>>() };
    Some(f(&env, ctx))
}

fn status(f: impl for<'js> FnOnce(&Rc<Environment>, Ctx<'js>) -> UvResult<()>) -> i32 {
    current(f).map_or(UV_EINVAL, |result| result.err().unwrap_or(0))
}

fn lookup(env: &Environment, handle: Handle) -> UvResult<Rc<UvHandle>> {
    env.uv_loop
        .handles
        .borrow()
        .get(&handle.addr())
        .cloned()
        .ok_or(UV_EINVAL)
}

fn lookup_timer(env: &Environment, handle: Handle) -> UvResult<Rc<UvHandle>> {
    let handle = lookup(env, handle)?;
    if !matches!(handle.kind, Kind::Timer) || handle.closing.get() {
        return Err(UV_EINVAL);
    }
    Ok(handle)
}

fn validate_init(env: &Environment, loop_handle: Handle, handle: Handle) -> UvResult<()> {
    if env.closing.get()
        || loop_handle != env.uv_loop.handle()
        || handle.is_null()
        || env.uv_loop.handles.borrow().contains_key(&handle.addr())
    {
        return Err(UV_EINVAL);
    }
    Ok(())
}

unsafe fn init_prefix(handle: Handle, loop_handle: Handle, kind: i32) {
    // SAFETY: the caller supplies an aligned writable uv_async_t or uv_timer_t.
    // Write fields individually rather than touching any platform-private bytes.
    let prefix = handle.cast::<HandlePrefix>();
    unsafe {
        ptr::addr_of_mut!((*prefix).data).write(ptr::null_mut());
        ptr::addr_of_mut!((*prefix).loop_handle).write(loop_handle);
        ptr::addr_of_mut!((*prefix).kind).write(kind);
    }
}

fn invoke_callback(handle: &UvHandle, ctx: Ctx<'_>, cb: UvCallback) -> Result<()> {
    if let Some(env) = handle.owner.upgrade() {
        enter(&env, ctx, || {
            // SAFETY: the addon retains the handle and callback until uv_close
            // completes. Native code runs only on the originating VM thread.
            unsafe { cb(handle.address) };
            Ok(())
        })?;
    }
    Ok(())
}

fn stop(handle: &UvHandle, ctx: Ctx<'_>) -> Result<()> {
    if let Some(task) = handle.task.take() {
        match handle.kind {
            Kind::Async(_) => ops::close_source(ctx, task)?,
            Kind::Timer => scheduling::cancel_timer(ctx, task, false)?,
        }
    }
    Ok(())
}

fn finish_close(handle: &UvHandle, ctx: Ctx<'_>) -> Result<()> {
    if let Some(env) = handle.owner.upgrade() {
        // Unregister before the callback: it can free or reinitialize memory.
        env.uv_loop
            .handles
            .borrow_mut()
            .remove(&handle.address.addr());
        if let Some(cb) = handle.close_callback.take() {
            invoke_callback(handle, ctx, cb)?;
        }
    }
    Ok(())
}

pub(super) fn shutdown_uv_loop(ctx: Ctx<'_>) -> Result<()> {
    let uv_loop = state::with_state(ctx, |s| Ok(s.get::<RuntimeUvLoop>()?.0.borrow().clone()))?;
    let Some(uv_loop) = uv_loop else {
        return Ok(());
    };
    let mut first_error = None;
    // Cleanup hooks may have called uv_close after core cancelled all tasks.
    // Deliver only explicitly requested close callbacks; never run outstanding
    // notification or timer callbacks while the VM is being destroyed.
    loop {
        let next = uv_loop
            .handles
            .borrow()
            .values()
            .find(|handle| handle.closing.get())
            .cloned();
        let Some(handle) = next else {
            break;
        };
        if let Err(error) = finish_close(&handle, ctx) {
            first_error.get_or_insert(error);
        }
    }
    for handle in uv_loop.handles.borrow_mut().drain().map(|(_, h)| h) {
        handle.close_signal();
    }
    first_error.map_or(Ok(()), Err)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_default_loop() -> Handle {
    current(|env, _| env.uv_loop.handle()).unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_loop_get_data(loop_handle: Handle) -> Handle {
    current(|env, _| {
        if loop_handle != env.uv_loop.handle() {
            return ptr::null_mut();
        }
        // SAFETY: this is the live runtime-owned loop's public data field.
        unsafe { env.uv_loop.data.get().read() }
    })
    .unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_loop_set_data(loop_handle: Handle, data: Handle) {
    let _ = current(|env, _| {
        if loop_handle == env.uv_loop.handle() {
            // SAFETY: native loop operations are owner-thread only.
            unsafe { env.uv_loop.data.get().write(data) };
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_hrtime() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_nanos() as u64
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_now(loop_handle: Handle) -> u64 {
    current(|env, _| {
        if loop_handle == env.uv_loop.handle() {
            env.uv_loop.now.get()
        } else {
            0
        }
    })
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_update_time(loop_handle: Handle) {
    let _ = current(|env, _| {
        if loop_handle == env.uv_loop.handle() {
            env.uv_loop.update_time();
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_handle_size(kind: i32) -> usize {
    // Sizes of the supported libuv 1.x types on the 64-bit release targets,
    // as defined by uv.h and its Unix/Windows platform headers. Unknown
    // handle types intentionally return the libuv invalid-size sentinel.
    match (kind, cfg!(windows), cfg!(target_pointer_width = "64")) {
        (UV_HANDLE, _, true) => 96,
        (UV_ASYNC, false, true) => 128,
        (UV_ASYNC, true, true) => 224,
        (UV_TIMER, false, true) => 152,
        (UV_TIMER, true, true) => 160,
        _ => usize::MAX,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_handle_type_name(kind: i32) -> *const c_char {
    match kind {
        UV_ASYNC => c"async".as_ptr(),
        UV_HANDLE => c"handle".as_ptr(),
        UV_TIMER => c"timer".as_ptr(),
        _ => ptr::null(),
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_handle_get_data(handle: Handle) -> Handle {
    if handle.is_null() {
        return ptr::null_mut();
    }
    // SAFETY: callers supply a live libuv handle with the public prefix.
    unsafe { ptr::addr_of!((*handle.cast::<HandlePrefix>()).data).read() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_handle_set_data(handle: Handle, data: Handle) {
    if !handle.is_null() {
        // SAFETY: callers supply a writable handle and own its data field.
        unsafe { ptr::addr_of_mut!((*handle.cast::<HandlePrefix>()).data).write(data) };
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_handle_get_type(handle: Handle) -> i32 {
    if handle.is_null() {
        return 0;
    }
    // SAFETY: the caller supplies an initialized libuv handle.
    unsafe { ptr::addr_of!((*handle.cast::<HandlePrefix>()).kind).read() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_handle_get_loop(handle: Handle) -> Handle {
    if handle.is_null() {
        return ptr::null_mut();
    }
    // SAFETY: the caller supplies an initialized libuv handle.
    unsafe { ptr::addr_of!((*handle.cast::<HandlePrefix>()).loop_handle).read() }
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_is_active(handle: Handle) -> i32 {
    current(|env, _| {
        i32::from(lookup(env, handle).is_ok_and(|h| !h.closing.get() && h.task.get().is_some()))
    })
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_is_closing(handle: Handle) -> i32 {
    current(|env, _| i32::from(!lookup(env, handle).is_ok_and(|h| !h.closing.get()))).unwrap_or(1)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_has_ref(handle: Handle) -> i32 {
    current(|env, _| i32::from(lookup(env, handle).is_ok_and(|h| h.referenced.get()))).unwrap_or(0)
}

fn set_ref(handle: Handle, referenced: bool) {
    let _ = current(|env, ctx| {
        if let Ok(handle) = lookup(env, handle) {
            if handle.closing.get() {
                return;
            }
            if let Some(task) = handle.task.get() {
                let result = match handle.kind {
                    Kind::Async(_) => ops::set_referenced(ctx, task, referenced),
                    Kind::Timer => scheduling::set_timer_referenced(ctx, task, referenced),
                };
                if result.is_err() {
                    return;
                }
            }
            handle.referenced.set(referenced);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_ref(handle: Handle) {
    set_ref(handle, true);
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_unref(handle: Handle) {
    set_ref(handle, false);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_async_init(
    loop_handle: Handle,
    address: Handle,
    callback: Option<UvCallback>,
) -> i32 {
    status(|env, ctx| {
        validate_init(env, loop_handle, address)?;
        let signal = Arc::new(AsyncSignal::new());
        let handle = UvHandle::new(address, env, Kind::Async(signal.clone()));
        handle.callback.set(callback);
        let owner = handle.clone();
        let dispatch = Function::new(ctx, "uvAsyncDispatch", 0, move |args| {
            if !owner.closing.get()
                && let Kind::Async(signal) = &owner.kind
            {
                signal.pending.swap(false, Ordering::AcqRel);
                if let Some(callback) = owner.callback.get() {
                    invoke_callback(&owner, args.ctx(), callback)?;
                }
            }
            Ok(args.ctx().undefined())
        })
        .map_err(|_| UV_EINVAL)?;
        let mut registry = signals().lock().unwrap_or_else(|error| error.into_inner());
        if registry.contains_key(&address.addr()) {
            return Err(UV_EINVAL);
        }
        let worker = signal.clone();
        let task = ops::spawn_source(ctx, dispatch, true, move |sender| async move {
            loop {
                worker.notify.notified().await;
                if worker.closed.load(Ordering::Acquire) || !sender.send(()) {
                    break;
                }
            }
        })
        .map_err(|_| UV_EINVAL)?;
        handle.task.set(Some(task));
        // SAFETY: validation succeeded and the caller owns writable handle storage.
        unsafe { init_prefix(address, loop_handle, UV_ASYNC) };
        env.uv_loop
            .handles
            .borrow_mut()
            .insert(address.addr(), handle);
        registry.insert(address.addr(), signal);
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_async_send(handle: Handle) -> i32 {
    let signal = signals()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&handle.addr())
        .cloned();
    signal.map_or(UV_EINVAL, |signal| signal.send())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn uv_timer_init(loop_handle: Handle, address: Handle) -> i32 {
    status(|env, _| {
        validate_init(env, loop_handle, address)?;
        let handle = UvHandle::new(address, env, Kind::Timer);
        // SAFETY: the caller supplies writable uv_timer_t storage.
        unsafe { init_prefix(address, loop_handle, UV_TIMER) };
        env.uv_loop
            .handles
            .borrow_mut()
            .insert(address.addr(), handle);
        Ok(())
    })
}

fn arm_timer(handle: &Rc<UvHandle>, ctx: Ctx<'_>, timeout: u64) -> Result<()> {
    stop(handle, ctx)?;
    let owner = handle.clone();
    let dispatch = Function::new(ctx, "uvTimerDispatch", 0, move |args| {
        owner.task.set(None);
        if !owner.closing.get() {
            let repeat = owner.repeat.get();
            if repeat != 0 {
                // Libuv rearms the timer before invoking the callback. Changes
                // to repeat inside the callback affect the following rearm.
                arm_timer(&owner, args.ctx(), repeat)?;
            }
            if let Some(callback) = owner.callback.get() {
                invoke_callback(&owner, args.ctx(), callback)?;
            }
        }
        Ok(args.ctx().undefined())
    })?;
    let task = scheduling::schedule_timer(
        ctx,
        dispatch,
        scheduling::TimerKind::Timeout(Duration::from_millis(timeout)),
    )?;
    scheduling::set_timer_referenced(ctx, task, handle.referenced.get())?;
    handle.task.set(Some(task));
    handle
        .deadline
        .set((uv_hrtime() / 1_000_000).saturating_add(timeout));
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_start(
    address: Handle,
    callback: Option<UvCallback>,
    timeout: u64,
    repeat: u64,
) -> i32 {
    status(|env, ctx| {
        let callback = callback.ok_or(UV_EINVAL)?;
        let handle = lookup_timer(env, address)?;
        if env.closing.get() {
            return Err(UV_EINVAL);
        }
        handle.callback.set(Some(callback));
        handle.repeat.set(repeat);
        arm_timer(&handle, ctx, timeout).map_err(|_| UV_EINVAL)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_stop(address: Handle) -> i32 {
    status(|env, ctx| {
        let handle = lookup_timer(env, address)?;
        stop(&handle, ctx).map_err(|_| UV_EINVAL)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_again(address: Handle) -> i32 {
    status(|env, ctx| {
        let handle = lookup_timer(env, address)?;
        if env.closing.get() || handle.callback.get().is_none() {
            return Err(UV_EINVAL);
        }
        let repeat = handle.repeat.get();
        if repeat != 0 {
            arm_timer(&handle, ctx, repeat).map_err(|_| UV_EINVAL)?;
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_set_repeat(address: Handle, repeat: u64) {
    let _ = current(|env, _| {
        if let Ok(handle) = lookup_timer(env, address) {
            handle.repeat.set(repeat);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_get_repeat(address: Handle) -> u64 {
    current(|env, _| lookup_timer(env, address).map_or(0, |h| h.repeat.get())).unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_timer_get_due_in(address: Handle) -> u64 {
    current(|env, _| {
        lookup_timer(env, address).map_or(0, |handle| {
            if handle.task.get().is_some() {
                handle.deadline.get().saturating_sub(env.uv_loop.now.get())
            } else {
                0
            }
        })
    })
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn uv_close(address: Handle, callback: Option<UvCallback>) {
    let _ = current(|env, ctx| {
        let Ok(handle) = lookup(env, address) else {
            return;
        };
        if handle.closing.replace(true) {
            return;
        }
        handle.close_callback.set(callback);
        handle.close_signal();
        let _ = stop(&handle, ctx);
        // A close callback is always asynchronous and keeps the runtime
        // alive, even when the handle itself was unreferenced or inactive.
        if !env.closing.get()
            && let Ok(dispatch) = Function::new(ctx, "uvCloseDispatch", 0, move |args| {
                finish_close(&handle, args.ctx())?;
                Ok(args.ctx().undefined())
            })
        {
            let _ = scheduling::schedule_timer(ctx, dispatch, scheduling::TimerKind::Immediate);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_coalesce_until_the_owner_delivers() {
        let signal = AsyncSignal::new();
        assert_eq!(signal.send(), 0);
        assert_eq!(signal.send(), 0);
        assert!(signal.pending.swap(false, Ordering::AcqRel));
        assert_eq!(signal.send(), 0);
        assert!(signal.pending.load(Ordering::Acquire));
        signal.closed.store(true, Ordering::Release);
        assert_eq!(signal.send(), UV_EINVAL);
    }

    #[test]
    fn public_handle_prefix_matches_c_layout() {
        assert_eq!(std::mem::offset_of!(HandlePrefix, data), 0);
        assert_eq!(
            std::mem::offset_of!(HandlePrefix, loop_handle),
            std::mem::size_of::<Handle>()
        );
        assert_eq!(
            std::mem::offset_of!(HandlePrefix, kind),
            2 * std::mem::size_of::<Handle>()
        );
    }
}
