//! Per-VM host state reachable from LibJS host hooks and native operations.
//!
//! LibJS host hooks are plain function pointers that receive only the VM, so Tuki keeps
//! its per-runtime state in one embedder cell installed as the VM's agent data. The
//! cell traces every JavaScript value the host holds between calls: queued jobs, ticks,
//! timer callbacks, promises of pending native operations, and unhandled rejections.
//! It is traced only on the VM's owning thread, because its queues are not synchronized.
//!
//! Rust services are held through weak references. The runtime owns them and releases
//! them before destroying the VM, so dropping the cell during VM teardown never runs
//! service destructors.

use std::{
    cell::{Cell, OnceCell},
    collections::{HashMap, VecDeque},
    rc::{Rc, Weak},
};

use libjs_sys::libjs_rust::api::{
    self, CellRoot, EmbedderCell, EmbedderClass, EmbedderValue, ForeignCellSlot, FunctionObject,
    Gc, GcRefCell, HeapFunction, JobCallback, Module, Object, Promise, Realm, RejectionOperation,
    ThrowCompletionOr, Trace, Visitor, Vm, WeakMap,
};

use super::event_loop::{LoopState, TaskId};
use crate::{
    module_loader::{resolver::ModuleResolution, source_map::SourceMapState},
    state::State,
    values::{Ctx, Error, Result},
};

pub(crate) enum Job {
    /// A promise reaction or other job enqueued by LibJS.
    Engine(Gc<HeapFunction>, AsyncContext),
    /// A `queueMicrotask` callback.
    Callback(Gc<Object>, AsyncContext),
}

// SAFETY: Visits the callback and context cells held by each variant.
unsafe impl Trace for Job {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        match self {
            Self::Engine(job, context) => {
                job.trace(visitor);
                context.trace(visitor);
            }
            Self::Callback(callback, context) => {
                callback.trace(visitor);
                context.trace(visitor);
            }
        }
    }
}

pub(crate) type AsyncContext = Option<Gc<Object>>;

/// Keeps the previous context rooted while JavaScript runs with another context.
pub(crate) struct ContextGuard<'a> {
    host: &'a HostState,
    previous: AsyncContext,
    _root: Option<CellRoot<Object>>,
}

impl Drop for ContextGuard<'_> {
    fn drop(&mut self) {
        self.host.async_context.set(self.previous);
    }
}

pub(crate) struct EngineJobGuard<'a> {
    host: &'a HostState,
    previous: bool,
}

impl Drop for EngineJobGuard<'_> {
    fn drop(&mut self) {
        self.host.job_callback_pending.set(self.previous);
    }
}

struct JobContext {
    frame: Gc<Object>,
}

static JOB_CONTEXT: EmbedderClass<JobContext> =
    EmbedderClass::new("TukiJobContext").traced_on_owner_thread_only();

// SAFETY: The context map is the only retained JS cell.
unsafe impl Trace for JobContext {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.frame.trace(visitor);
    }
}

impl EmbedderValue for JobContext {
    const CLASS: &'static EmbedderClass<Self> = &JOB_CONTEXT;
}

pub(crate) struct Tick {
    pub context: AsyncContext,
    pub callback: Gc<Object>,
    pub arguments: Option<Gc<Object>>,
}

// SAFETY: Visits the callback, arguments and context cells.
unsafe impl Trace for Tick {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.callback.trace(visitor);
        self.arguments.trace(visitor);
        self.context.trace(visitor);
    }
}

/// The core `DOMException` interfaces and the internal slots of their instances, which
/// structured serialization reads and creates without running user code.
#[derive(Clone, Copy)]
pub(crate) struct DomExceptionInterfaces {
    pub dom_exception: Gc<FunctionObject>,
    pub quota_exceeded_error: Gc<FunctionObject>,
    pub fields: Gc<WeakMap>,
}

// SAFETY: Visits all three cells.
unsafe impl Trace for DomExceptionInterfaces {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.dom_exception.trace(visitor);
        self.quota_exceeded_error.trace(visitor);
        self.fields.trace(visitor);
    }
}

#[derive(Default)]
pub(crate) struct Services {
    pub event_loop: Weak<LoopState>,
    pub state: Weak<State>,
    pub resolution: Weak<ModuleResolution>,
    pub source_maps: Weak<SourceMapState>,
}

pub(crate) struct HostState {
    pub(crate) roots: Rc<crate::values::persistent::RootRegistry>,
    pub jobs: GcRefCell<VecDeque<Job>>,
    pub async_context: Cell<AsyncContext>,
    pub task_contexts: GcRefCell<HashMap<TaskId, Gc<Object>>>,
    /// First HostCallJobCallback in a promise job owns that job's context.
    job_callback_pending: Cell<bool>,
    pub main_realm: Cell<Option<Gc<Realm>>>,
    pub ticks: GcRefCell<VecDeque<Tick>>,
    pub rejections: GcRefCell<Vec<(Gc<Promise>, AsyncContext)>>,
    pub handled_rejections: GcRefCell<Vec<Gc<Promise>>>,
    /// Optional host lifecycle dispatcher, registered by the embedding extension.
    pub lifecycle: Cell<Option<Gc<Object>>>,
    pub timers: GcRefCell<HashMap<TaskId, Gc<Object>>>,
    /// Callbacks of open event sources.
    pub sources: GcRefCell<HashMap<TaskId, Gc<Object>>>,
    pub promises: GcRefCell<HashMap<TaskId, Gc<Promise>>>,
    /// Module records by canonical identity. LibJS requires the same record for every
    /// load of an identity, and records cannot be unloaded.
    pub modules: GcRefCell<HashMap<String, Gc<Module>>>,
    /// Facades that add `__esModule` for `require()` of default-exporting modules.
    pub facades: GcRefCell<HashMap<String, Gc<Module>>>,
    /// The `tuki:core/commonjs` namespace, once loaded.
    pub commonjs_loader: Cell<Option<Gc<Object>>>,
    /// Compiles and instantiates imported WebAssembly modules, once registered.
    pub webassembly_loader: Cell<Option<Gc<Object>>>,
    /// Runs `module.registerHooks()` chains. Set only while hooks are registered.
    pub module_hooks: Cell<Option<Gc<Object>>>,
    /// JSON values parsed for ESM imports, shared with the first CommonJS require.
    pub json: GcRefCell<HashMap<String, api::Value>>,
    /// Registered by `tuki:core/dom-exception` during bootstrap.
    pub dom_exception: Cell<Option<DomExceptionInterfaces>>,
    services: OnceCell<Services>,
}

static HOST_STATE: EmbedderClass<HostState> =
    EmbedderClass::new("TukiHostState").traced_on_owner_thread_only();

// SAFETY: The class is traced only on the owning thread, where no GcRefCell borrow
// overlaps a collection. Every queue and table visits all cells it holds. Services are
// plain Rust values.
unsafe impl Trace for HostState {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.jobs.trace(visitor);
        self.async_context.trace(visitor);
        self.task_contexts.trace(visitor);
        self.main_realm.trace(visitor);
        self.ticks.trace(visitor);
        self.rejections.trace(visitor);
        self.handled_rejections.trace(visitor);
        self.lifecycle.trace(visitor);
        self.timers.trace(visitor);
        self.sources.trace(visitor);
        self.promises.trace(visitor);
        self.modules.trace(visitor);
        self.facades.trace(visitor);
        self.commonjs_loader.trace(visitor);
        self.webassembly_loader.trace(visitor);
        self.module_hooks.trace(visitor);
        self.json.trace(visitor);
        self.dom_exception.trace(visitor);
    }
}

impl EmbedderValue for HostState {
    const CLASS: &'static EmbedderClass<Self> = &HOST_STATE;
}

impl HostState {
    /// Allocate the host state and install it and the host hooks on `vm`.
    pub(crate) fn install(vm: &Vm) {
        let cell = HOST_STATE.allocate(vm, |_| HostState {
            roots: Rc::default(),
            jobs: GcRefCell::default(),
            async_context: Cell::new(None),
            task_contexts: GcRefCell::default(),
            job_callback_pending: Cell::new(false),
            main_realm: Cell::new(None),
            ticks: GcRefCell::default(),
            rejections: GcRefCell::default(),
            handled_rejections: GcRefCell::default(),
            lifecycle: Cell::new(None),
            timers: GcRefCell::default(),
            sources: GcRefCell::default(),
            promises: GcRefCell::default(),
            modules: GcRefCell::default(),
            facades: GcRefCell::default(),
            commonjs_loader: Cell::new(None),
            webassembly_loader: Cell::new(None),
            module_hooks: Cell::new(None),
            json: GcRefCell::default(),
            dom_exception: Cell::new(None),
            services: OnceCell::new(),
        });

        vm.set_agent_data(cell);
        vm.set_host_enqueue_promise_job(enqueue_promise_job);
        vm.set_host_make_job_callback(make_job_callback);
        vm.set_host_call_job_callback(call_job_callback);
        vm.set_host_promise_job_queue_is_empty(promise_job_queue_is_empty);
        vm.set_host_promise_rejection_tracker(track_rejection);
    }

    pub(crate) fn set_services(vm: &Vm, services: Services) -> Result<()> {
        Self::get(vm)?
            .services
            .set(services)
            .map_err(|_| Error::message("Runtime services are already installed"))
    }

    pub(crate) fn get(vm: &Vm) -> Result<&HostState> {
        let cell: &EmbedderCell<HostState> = Self::cell(vm)?;

        Ok(cell)
    }

    fn cell(vm: &Vm) -> Result<&EmbedderCell<HostState>> {
        let cell = vm
            .agent_data::<HostState>()
            .ok_or_else(|| Error::message("Runtime host state is unavailable"))?;

        let pointer = cell.as_non_null().as_ptr().cast_const();
        // SAFETY: The VM keeps its agent data alive for as long as it exists, and `vm`
        // is borrowed for the returned lifetime. The cell is only read through shared
        // references; its queues use GcRefCell.
        let cell = unsafe { &*pointer };

        Ok(cell)
    }

    fn services(&self) -> Result<&Services> {
        self.services
            .get()
            .ok_or_else(|| Error::message("Runtime services are unavailable"))
    }

    pub(crate) fn enter_context(&self, context: AsyncContext) -> ContextGuard<'_> {
        let previous = self.async_context.get();
        let root = previous.map(CellRoot::new);
        self.async_context.set(context);
        ContextGuard {
            host: self,
            previous,
            _root: root,
        }
    }

    /// The outer job scope restores context even if the reaction or settlement throws.
    pub(crate) fn enter_engine_job(&self) -> EngineJobGuard<'_> {
        EngineJobGuard {
            host: self,
            previous: self.job_callback_pending.replace(true),
        }
    }

    pub(crate) fn capture_task_context(&self, vm: &Vm, id: TaskId) {
        if let Some(context) = self.async_context.get() {
            self.task_contexts.borrow_mut(vm).insert(id, context);
        }
    }

    /// Drop queued work and the values of pending tasks after an execution stops.
    pub(crate) fn clear_tasks(&self, vm: &Vm) {
        self.jobs.borrow_mut(vm).clear();
        self.ticks.borrow_mut(vm).clear();
        self.rejections.borrow_mut(vm).clear();
        self.handled_rejections.borrow_mut(vm).clear();
        self.timers.borrow_mut(vm).clear();
        self.sources.borrow_mut(vm).clear();
        self.promises.borrow_mut(vm).clear();
        self.task_contexts.borrow_mut(vm).clear();
    }

    /// Release every retained JavaScript value before the VM is destroyed.
    pub(crate) fn release(&self, vm: &Vm) {
        self.clear_tasks(vm);
        self.async_context.set(None);
        self.modules.borrow_mut(vm).clear();
        self.facades.borrow_mut(vm).clear();
        self.commonjs_loader.set(None);
        self.webassembly_loader.set(None);
        self.module_hooks.set(None);
        self.json.borrow_mut(vm).clear();
        self.dom_exception.set(None);
        self.lifecycle.set(None);
        self.main_realm.set(None);
    }
}

fn upgrade<T>(service: &Weak<T>) -> Result<Rc<T>> {
    service
        .upgrade()
        .ok_or_else(|| Error::message("The runtime was dropped"))
}

pub(crate) fn event_loop(ctx: Ctx<'_>) -> Result<Rc<LoopState>> {
    loop_state(ctx.vm())
}

/// The loop state for host hooks that receive only the VM.
pub(crate) fn loop_state(vm: &Vm) -> Result<Rc<LoopState>> {
    upgrade(&HostState::get(vm)?.services()?.event_loop)
}

pub(crate) fn state(ctx: Ctx<'_>) -> Result<Rc<State>> {
    upgrade(&HostState::get(ctx.vm())?.services()?.state)
}

pub(crate) fn resolution(ctx: Ctx<'_>) -> Result<Rc<ModuleResolution>> {
    upgrade(&HostState::get(ctx.vm())?.services()?.resolution)
}

pub(crate) fn source_maps(ctx: Ctx<'_>) -> Result<Rc<SourceMapState>> {
    upgrade(&HostState::get(ctx.vm())?.services()?.source_maps)
}

fn enqueue_promise_job(vm: &Vm, job: Gc<HeapFunction>, _: Option<Gc<Realm>>) {
    match HostState::get(vm) {
        Ok(host) => host
            .jobs
            .borrow_mut(vm)
            .push_back(Job::Engine(job, host.async_context.get())),
        // Without host state no job could ever run. Stop the VM instead of losing it.
        Err(_) => vm.request_interrupt(),
    }
}

// Promise reactions must inherit the registration context, not the resolver's context.
fn make_job_callback(vm: &Vm, callback: Gc<FunctionObject>) -> Gc<JobCallback> {
    let custom_data = ForeignCellSlot::empty();
    if let Some(context) = HostState::get(vm)
        .ok()
        .and_then(|host| host.async_context.get())
    {
        let data = JOB_CONTEXT.allocate(vm, |_| JobContext { frame: context });
        // SAFETY: The slot traces this live embedder cell on the VM heap.
        unsafe { custom_data.set(Some(data.as_non_null().cast())) };
        // Keep the embedder cell rooted across allocation of the callback record.
        let _root = CellRoot::new(data);
        return JobCallback::create(vm, callback, custom_data);
    }
    JobCallback::create(vm, callback, custom_data)
}

fn call_job_callback(
    vm: &Vm,
    callback: Gc<JobCallback>,
    this_value: api::Value,
    arguments: &[api::Value],
) -> ThrowCompletionOr<api::Value> {
    let context = callback.custom_data().and_then(|data| {
        // SAFETY: Only this VM's HostMakeJobCallback populates this slot.
        unsafe { JOB_CONTEXT.downcast(data) }.map(|data| data.frame)
    });
    let host = HostState::get(vm).expect("host state is installed before callbacks");
    // Promise reaction jobs settle their result after HostCallJobCallback returns.
    // Keep the reaction frame installed for settlement (including thenable jobs).
    // Nested or non-promise callbacks still use their own scoped restoration.
    if host.job_callback_pending.replace(false) {
        host.async_context.set(context);
        return api::call(
            vm,
            api::Value::from_object(callback.callback()),
            this_value,
            arguments,
        );
    }
    let _guard = host.enter_context(context);
    api::call(
        vm,
        api::Value::from_object(callback.callback()),
        this_value,
        arguments,
    )
}

fn promise_job_queue_is_empty(vm: &Vm) -> bool {
    HostState::get(vm).is_ok_and(|host| host.jobs.borrow().is_empty())
}

fn track_rejection(vm: &Vm, promise: Gc<Promise>, operation: RejectionOperation) {
    let Ok(host) = HostState::get(vm) else {
        return;
    };
    let mut rejections = host.rejections.borrow_mut(vm);

    match operation {
        RejectionOperation::Reject => rejections.push((promise, host.async_context.get())),
        RejectionOperation::Handle => {
            let pending = rejections.len();
            rejections.retain(|(candidate, _)| *candidate != promise);
            // JS keeps a weak map of the rejections that were actually reported.
            // Do not retain a rejected promise forever waiting for a handler.
            if pending == rejections.len() && host.lifecycle.get().is_some() {
                host.handled_rejections.borrow_mut(vm).push(promise);
            }
        }
    }
}
