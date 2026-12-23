//! The LibJS VM and realm that one runtime owns.

use std::rc::Rc;

use libjs_sys::libjs_rust::api::{CellRoot, OwnedExecutionContext, Realm, Vm};

use super::{host::HostState, libcore::Adapter};
use crate::{error::TukiError, values::Ctx};

pub(crate) struct Engine {
    // Fields drop in order: the realm's execution context is popped in Drop, then the
    // realm root is released while its heap exists, then the VM is destroyed, and the
    // thread's LibCore adapter outlives the VM's collector.
    context: Option<OwnedExecutionContext>,
    roots: Rc<crate::values::persistent::RootRegistry>,
    _realm: CellRoot<Realm>,
    vm: Box<Vm>,
    adapter: Rc<Adapter>,
}

impl Engine {
    pub(crate) fn new() -> Result<Self, TukiError> {
        let adapter = Adapter::current()?;
        let vm = Vm::create();

        HostState::install(&vm);

        let roots = HostState::get(&vm)
            .map_err(|error| TukiError::Engine(error.to_string()))?
            .roots
            .clone();

        // The realm's context stays on the execution context stack for the VM's life,
        // so host code always runs with this realm current.
        let context = Realm::initialize_host_defined_realm(&vm, None, None)
            .map_err(|_| TukiError::Engine("Failed to initialize the JavaScript realm".into()))?;
        let realm = context
            .realm()
            .ok_or_else(|| TukiError::Engine("Realm initialization returned no realm".into()))?;

        HostState::get(&vm)
            .map_err(|error| TukiError::Engine(error.to_string()))?
            .main_realm
            .set(Some(realm));

        Ok(Self {
            context: Some(context),
            roots,
            _realm: CellRoot::new(realm),
            vm,
            adapter,
        })
    }

    pub(crate) fn with<R>(&self, operation: impl FnOnce(Ctx<'_>) -> R) -> R {
        operation(Ctx::with_roots(&self.vm, &self.roots))
    }

    pub(crate) fn vm(&self) -> &Vm {
        &self.vm
    }

    pub(crate) fn adapter(&self) -> &Adapter {
        &self.adapter
    }

    pub(crate) fn collect_garbage(&self) {
        self.vm.heap().collect_garbage();
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.roots.release();

        if let Some(context) = self.context.take() {
            // The context must stay allocated until it leaves the stack.
            self.vm.pop_execution_context();
            drop(context);
        }
    }
}
