//! Services LibCore's event loop from Tuki's Tokio event loop.
//!
//! LibGC schedules collector maintenance, such as idle sweeping, through LibCore timers
//! and deferred calls. `native/core_tokio.cpp` installs a LibCore event loop
//! implementation that forwards timer registrations here and wakes this thread when
//! another thread posts an event. Tuki's event loop dispatches that work between host
//! tasks and while it waits. LibCore work never keeps a runtime alive on its own.
//!
//! LibCore keeps one event queue per thread, so every runtime on a thread shares one
//! adapter. It is attached by the first runtime and detached after the last one is
//! dropped, after their VMs.

use std::{
    cell::RefCell,
    collections::{BTreeSet, HashMap},
    ffi::c_void,
    marker::PhantomData,
    rc::{Rc, Weak},
    sync::Arc,
    time::Duration,
};

use tokio::{sync::Notify, time::Instant};

use crate::error::TukiError;

#[repr(C)]
struct Callbacks {
    schedule: extern "C" fn(*mut c_void, isize, u64, bool),
    cancel: extern "C" fn(*mut c_void, isize),
    wake: extern "C" fn(*mut c_void),
    unsupported: extern "C" fn(*mut c_void, u32),
}

unsafe extern "C" {
    fn tuki_core_attach(callbacks: Callbacks, context: *mut c_void, wake: *mut c_void) -> bool;
    fn tuki_core_detach();
    fn tuki_core_fire_timer(id: isize) -> bool;
    fn tuki_core_dispatch_events() -> usize;
    fn tuki_core_has_events() -> bool;
}

// Timers fired per dispatch. Bounds the time LibCore work takes from host tasks.
const TIMER_BATCH: usize = 64;

#[derive(Clone, Copy)]
struct Timer {
    deadline: Instant,
    interval: Duration,
    repeating: bool,
}

#[derive(Default)]
struct Timers {
    entries: HashMap<isize, Timer>,
    deadlines: BTreeSet<(Instant, isize)>,
}

impl Timers {
    fn remove(&mut self, id: isize) {
        if let Some(timer) = self.entries.remove(&id) {
            self.deadlines.remove(&(timer.deadline, id));
        }
    }

    fn insert(&mut self, id: isize, timer: Timer) {
        self.remove(id);
        self.deadlines.insert((timer.deadline, id));
        self.entries.insert(id, timer);
    }

    fn next_deadline(&self) -> Option<Instant> {
        self.deadlines.first().map(|(deadline, _)| *deadline)
    }

    fn pop_due(&mut self) -> Option<isize> {
        let &(deadline, id) = self.deadlines.first()?;
        // The loop dispatches between every host task, usually with no LibCore timer.
        // Reading the clock only when one exists keeps that check free.
        let now = Instant::now();

        if deadline > now {
            return None;
        }

        let timer = self.entries.get(&id).copied()?;

        self.remove(id);

        if timer.repeating {
            self.insert(
                id,
                Timer {
                    deadline: now + timer.interval,
                    ..timer
                },
            );
        }

        Some(id)
    }
}

struct State {
    timers: RefCell<Timers>,
    unsupported: RefCell<Option<u32>>,
    notify: Arc<Notify>,
}

extern "C" fn schedule(context: *mut c_void, id: isize, nanoseconds: u64, repeating: bool) {
    // SAFETY: LibCore registers timers only on the attached thread, before detach returns,
    // while the adapter's boxed State is alive.
    let state = unsafe { &*context.cast::<State>() };
    let interval = Duration::from_nanos(nanoseconds);

    state.timers.borrow_mut().insert(
        id,
        Timer {
            deadline: Instant::now() + interval,
            interval,
            repeating,
        },
    );
    state.notify.notify_one();
}

extern "C" fn cancel(context: *mut c_void, id: isize) {
    // SAFETY: As for `schedule`.
    let state = unsafe { &*context.cast::<State>() };

    state.timers.borrow_mut().remove(id);
}

extern "C" fn wake(context: *mut c_void) {
    // SAFETY: The bridge holds its registry lock during this call, and the adapter keeps
    // the Arc alive until detach removes it. Notify is thread-safe.
    let notify = unsafe { &*context.cast::<Notify>() };

    notify.notify_one();
}

extern "C" fn unsupported(context: *mut c_void, operation: u32) {
    // SAFETY: As for `schedule`.
    let state = unsafe { &*context.cast::<State>() };

    *state.unsupported.borrow_mut() = Some(operation);
    state.notify.notify_one();
}

pub(crate) struct Adapter {
    state: Box<State>,
    _wake_context: Arc<Notify>,
    // LibCore's queue belongs to this thread.
    _owning_thread: PhantomData<Rc<()>>,
}

thread_local! {
    static ADAPTER: RefCell<Weak<Adapter>> = const { RefCell::new(Weak::new()) };
}

impl Adapter {
    /// The adapter of the current thread, attaching it on first use.
    pub(crate) fn current() -> Result<Rc<Self>, TukiError> {
        if let Some(adapter) = ADAPTER.with(|adapter| adapter.borrow().upgrade()) {
            return Ok(adapter);
        }

        let adapter = Rc::new(Self::attach()?);

        ADAPTER.with(|current| *current.borrow_mut() = Rc::downgrade(&adapter));

        Ok(adapter)
    }

    fn attach() -> Result<Self, TukiError> {
        let notify = Arc::new(Notify::new());
        let mut state = Box::new(State {
            timers: RefCell::new(Timers::default()),
            unsupported: RefCell::new(None),
            notify: notify.clone(),
        });
        let callbacks = Callbacks {
            schedule,
            cancel,
            wake,
            unsupported,
        };
        // SAFETY: The state box and the Notify inside the Arc keep their addresses until
        // Drop detaches the bridge, and the adapter cannot leave this thread.
        let attached = unsafe {
            tuki_core_attach(
                callbacks,
                (&raw mut *state).cast(),
                Arc::as_ptr(&notify).cast_mut().cast(),
            )
        };

        if !attached {
            return Err(TukiError::Engine(
                "Another LibCore event loop is attached to this thread".into(),
            ));
        }

        Ok(Self {
            state,
            _wake_context: notify,
            _owning_thread: PhantomData,
        })
    }

    /// Run due LibCore timers and posted events. Must not be called while a JavaScript
    /// value borrow or runtime state borrow is held, because callbacks may collect.
    pub(crate) fn dispatch(&self) -> Result<usize, TukiError> {
        if let Some(operation) = self.state.unsupported.borrow_mut().take() {
            return Err(TukiError::Engine(format!(
                "LibCore requested unsupported event loop operation {operation}"
            )));
        }

        let mut dispatched = 0;

        for _ in 0..TIMER_BATCH {
            let due = self.state.timers.borrow_mut().pop_due();
            let Some(id) = due else {
                break;
            };

            // SAFETY: Called on the owning thread with no Rust borrow held. The bridge
            // checks the receiver's weak reference and timer generation.
            if unsafe { tuki_core_fire_timer(id) } {
                dispatched += 1;
            }
        }

        // SAFETY: The queue belongs to this thread, and no Rust borrow is held.
        dispatched += unsafe { tuki_core_dispatch_events() };

        Ok(dispatched)
    }

    /// Wait until LibCore has work to dispatch. Returns immediately if it already has.
    pub(crate) async fn wait(&self) {
        let notified = self.state.notify.notified();

        tokio::pin!(notified);
        // Register before checking for work so a wakeup in between is not lost.
        notified.as_mut().enable();

        // SAFETY: Reading the queue state runs no callbacks.
        if unsafe { tuki_core_has_events() } {
            return;
        }

        let deadline = self.state.timers.borrow().next_deadline();

        match deadline {
            Some(deadline) => {
                tokio::select! {
                    _ = &mut notified => {}
                    _ = tokio::time::sleep_until(deadline) => {}
                }
            }
            None => notified.await,
        }
    }
}

impl Drop for Adapter {
    fn drop(&mut self) {
        // SAFETY: Runtimes hold the adapter until their VMs are destroyed, so no LibGC
        // receiver remains. Detach cancels timers and revokes cross-thread posting before
        // the callback contexts are freed.
        unsafe { tuki_core_detach() };
    }
}
