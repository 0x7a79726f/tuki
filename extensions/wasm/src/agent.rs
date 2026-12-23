//! A store belongs to exactly one Tuki VM and its LibGC heap.
//! No store, JS values, or engine handles are sent to worker threads.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    ptr::NonNull,
    rc::Rc,
    sync::Arc,
};

use libjs_sys::libjs_rust::api::{self, ArrayBuffer, GcWeak, Vm};
use libjs_sys::libwasm_engine::runtime::{MemoryAddress, Store, Trap};
use tokio::sync::Semaphore;
use tuki_core::{
    state,
    values::{Ctx, Error, Function, Persistent, Result, engine},
};

pub(crate) type Buffers = Rc<RefCell<HashMap<MemoryAddress, GcWeak<ArrayBuffer>>>>;

/// The store a running host function got from the engine, if one runs.
pub(crate) type ActiveStore = Rc<Cell<Option<NonNull<Store>>>>;

pub(crate) struct Agent {
    vm: NonNull<Vm>,
    store: RefCell<Option<Store>>,
    pub buffers: Buffers,
    pub pending: Rc<RefCell<Option<Error>>>,
    pub active: ActiveStore,
    pub jobs: Arc<Semaphore>,
    error_factory: RefCell<Option<Persistent>>,
}

impl Agent {
    fn new(ctx: Ctx<'_>) -> Self {
        Self {
            // SAFETY: Extension state is destroyed before the runtime's VM.
            vm: NonNull::from(unsafe { engine::vm(ctx) }),
            store: RefCell::new(None),
            buffers: Default::default(),
            pending: Default::default(),
            active: Default::default(),
            jobs: Arc::new(Semaphore::new(2)),
            error_factory: RefCell::new(None),
        }
    }

    pub fn get(ctx: Ctx<'_>) -> Result<Rc<Self>> {
        state::with_state(ctx, |state| Ok(state.get::<Rc<Self>>()?.clone()))
    }

    pub fn set_error_factory(&self, factory: Function<'_>) {
        drop(
            self.error_factory
                .replace(Some(Persistent::save(factory.as_value()))),
        );
    }

    pub fn error(&self, ctx: Ctx<'_>, kind: &str, message: &str) -> Error {
        let factory = self
            .error_factory
            .borrow()
            .as_ref()
            .map(|factory| factory.restore::<Function<'_>>(ctx));
        match factory {
            Some(Ok(factory)) => {
                match factory.call(ctx.undefined(), &[ctx.string(kind), ctx.string(message)]) {
                    Ok(value) => Error::throw(value),
                    Err(error) => error,
                }
            }
            Some(Err(error)) => error,
            None => Error::message(message),
        }
    }

    pub fn trap(&self, ctx: Ctx<'_>, trap: Trap) -> Error {
        if let Some(error) = self.pending.borrow_mut().take() {
            return error;
        }
        if matches!(trap, Trap::StackExhausted) {
            return Error::range_error(trap.message());
        }
        self.error(ctx, "RuntimeError", &trap.message())
    }

    pub fn with_store<R>(
        &self,
        ctx: Ctx<'_>,
        operation: impl FnOnce(&mut Store) -> Result<R>,
    ) -> Result<R> {
        if !cfg!(any(
            target_arch = "x86_64",
            all(target_arch = "aarch64", not(windows))
        )) {
            return Err(self.error(
                ctx,
                "RuntimeError",
                "WebAssembly execution is not supported on this target",
            ));
        }
        // JavaScript that a WebAssembly import runs may use the store again, as emnapi
        // does. It goes through the store the engine gave the import, which the engine
        // does not touch until the import returns.
        if let Some(mut active) = self.active.get() {
            drop(self.pending.borrow_mut().take());
            // SAFETY: Host::call() sets this for as long as its store reference lives,
            // and the engine leaves the store alone while the host function runs.
            let result = operation(unsafe { active.as_mut() });
            drop(self.pending.borrow_mut().take());
            return result;
        }
        let mut slot = self.store.try_borrow_mut().map_err(|_| {
            self.error(
                ctx,
                "RuntimeError",
                "Reentrant WebAssembly execution is not supported",
            )
        })?;
        let store = slot.get_or_insert_with(|| {
            // SAFETY: The VM and its heap outlive this agent.
            let vm = unsafe { self.vm.as_ref() };
            let mut store = unsafe { Store::with_heap(vm.heap().raw()) };
            store.agent_waiter = Some(vm.agent_waiter().clone());
            // As in Node, memory.atomic.wait may block every thread, the main one too.
            // Terminating a worker interrupts its waits through the agent waiter.
            store.can_block = true;
            // SAFETY: Cleared in Drop before the store's context is destroyed.
            unsafe { vm.set_wasm_stack_limit_word(store.stack_limit_word()) };
            let buffers = self.buffers.clone();
            let vm = self.vm;
            store.memory_grow_callback = Some(Rc::new(move |memory| {
                // The engine calls this on its owner thread, before returning
                // to JS (also when memory.grow executes inside WebAssembly).
                invalidate_buffer(unsafe { vm.as_ref() }, &buffers, memory);
            }));
            store
        });
        drop(self.pending.borrow_mut().take());
        let result = operation(store);
        drop(self.pending.borrow_mut().take());
        result
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        if self.store.get_mut().is_some() {
            // SAFETY: Tuki drops extension state while the VM is still alive.
            unsafe { self.vm.as_ref().set_wasm_stack_limit_word(std::ptr::null()) };
        }
    }
}

pub(crate) fn invalidate_buffer(vm: &Vm, buffers: &Buffers, memory: MemoryAddress) {
    let previous = buffers.borrow_mut().remove(&memory);
    if let Some(buffer) = previous.and_then(|weak| weak.get()) {
        // A SharedArrayBuffer keeps its length when its memory grows, and cannot be
        // detached. The memory gets a new buffer of the new length.
        if buffer.is_shared_array_buffer() {
            return;
        }
        // The key on these buffers prevents user-initiated detachment.
        // This is the engine-owned detach step, invalidating cached views too.
        buffer.detach_buffer(vm);
    }
}

/// Remember the current `buffer` of a memory. The map holds it weakly.
pub(crate) fn cache_buffer(
    vm: &Vm,
    buffers: &Buffers,
    memory: MemoryAddress,
    buffer: libjs_sys::libjs_rust::api::Gc<ArrayBuffer>,
) {
    let mut buffers = buffers.borrow_mut();
    if buffers.len() == buffers.capacity() {
        buffers.retain(|_, weak| weak.get().is_some());
    }
    buffers.insert(memory, GcWeak::new(vm.heap(), buffer));
}

pub(crate) fn initialize(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(Rc::new(Agent::new(ctx)))?;
        Ok(())
    })
}

// Compile on bounded blocking jobs; only immutable compiled modules cross
// threads. The store and JS heap are never touched on a worker.
pub(crate) fn vm(ctx: Ctx<'_>) -> &api::Vm {
    // SAFETY: The context is live and all callers are on the owning thread.
    unsafe { engine::vm(ctx) }
}
