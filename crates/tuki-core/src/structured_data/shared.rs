//! State that the runtimes of this process share through messages: the bytes of
//! SharedArrayBuffer objects, and objects of extensions such as `WebAssembly.Module`.
//!
//! A message keeps what it names alive until it is dropped, however long it waits to be
//! received, and every runtime that deserializes it gets objects over the same state.

use std::{any::Any, rc::Rc, sync::Arc};

use libjs_sys::libjs_rust::api::{ArrayBuffer, Gc, SharedBackingStore};

use crate::values::{Ctx, Error, Object, Result, Value};

/// What an extension shares between the runtimes of this process. It must be safe to use
/// from any of their threads at the same time.
pub type SharedState = Arc<dyn Any + Send + Sync>;

/// Objects of an extension that the runtimes of this process can share. Every runtime that
/// loads the extension registers the interface under the same name.
pub trait SharedInterface: 'static {
    /// The state that `object` shares, if it is an instance of the interface. An instance
    /// that cannot be shared returns an error, which serialization propagates.
    fn share(&self, ctx: Ctx<'_>, object: &Object<'_>) -> Result<Option<SharedState>>;

    /// A new instance in `ctx` over `state`, which this interface shared in some runtime.
    fn revive<'js>(&self, ctx: Ctx<'js>, state: &SharedState) -> Result<Value<'js>>;

    /// The state of a SharedArrayBuffer whose storage the extension owns, if `buffer` is
    /// one, as a buffer of a shared `WebAssembly.Memory` is.
    fn share_buffer(&self, _ctx: Ctx<'_>, _buffer: Gc<ArrayBuffer>) -> Option<SharedState> {
        None
    }

    /// Whether a transfer list can transfer `object`: it is an instance of the interface
    /// that is not detached. Serialization checks the list before it serializes the value,
    /// so this must not change the object.
    fn is_transferable(&self, _ctx: Ctx<'_>, _object: &Object<'_>) -> Result<bool> {
        Ok(false)
    }

    /// The transfer steps of an object that [`Self::is_transferable`] accepted: detach it
    /// and return the state that [`Self::revive`] receives. Runs after the value has been
    /// serialized, in transfer list order.
    fn transfer(&self, _ctx: Ctx<'_>, _object: &Object<'_>) -> Result<SharedState> {
        Err(Error::message("The interface has no transfer steps"))
    }

    /// A new SharedArrayBuffer in `ctx` over state that [`Self::share_buffer`] returned.
    fn revive_buffer(
        &self,
        _ctx: Ctx<'_>,
        _state: &SharedState,
        _growable: bool,
    ) -> Result<Option<Gc<ArrayBuffer>>> {
        Ok(None)
    }
}

#[derive(Clone)]
struct RegisteredInterface {
    name: &'static str,
    interface: Rc<dyn SharedInterface>,
}

#[derive(Default)]
struct SharedInterfaces(Vec<RegisteredInterface>);

/// Register an extension's [`SharedInterface`] for the runtime of `ctx`.
pub fn register_shared_interface(
    ctx: Ctx<'_>,
    name: &'static str,
    interface: Rc<dyn SharedInterface>,
) -> Result<()> {
    crate::state::with_state(ctx, |state| {
        if !state.contains::<SharedInterfaces>()? {
            state.insert(SharedInterfaces::default())?;
        }

        let mut interfaces = state.get_mut::<SharedInterfaces>()?;

        if interfaces
            .0
            .iter()
            .any(|registered| registered.name == name)
        {
            return Err(Error::message(format!(
                "The shared interface {name} is already registered"
            )));
        }

        interfaces.0.push(RegisteredInterface { name, interface });

        Ok(())
    })
}

fn registered_interfaces(ctx: Ctx<'_>) -> Result<Vec<RegisteredInterface>> {
    crate::state::with_state(ctx, |state| {
        if !state.contains::<SharedInterfaces>()? {
            return Ok(Vec::new());
        }

        Ok(state.get::<SharedInterfaces>()?.0.clone())
    })
}

fn registered_interface(ctx: Ctx<'_>, name: &str) -> Result<Option<Rc<dyn SharedInterface>>> {
    Ok(registered_interfaces(ctx)?
        .into_iter()
        .find(|registered| registered.name == name)
        .map(|registered| registered.interface))
}

/// What a record names beside its bytes, by its position in the list.
#[derive(Clone)]
pub(super) enum Carried {
    /// The bytes of a fixed-length SharedArrayBuffer.
    Store(Arc<SharedBackingStore>),
    /// The state of an object or buffer of a registered interface.
    Interface {
        name: &'static str,
        state: SharedState,
    },
}

/// The state that `object` shares, if an interface claims it.
pub(super) fn share_object(ctx: Ctx<'_>, object: &Object<'_>) -> Result<Option<Carried>> {
    for registered in registered_interfaces(ctx)? {
        if let Some(state) = registered.interface.share(ctx, object)? {
            return Ok(Some(Carried::Interface {
                name: registered.name,
                state,
            }));
        }
    }

    Ok(None)
}

/// An interface object that a transfer list names, before its transfer steps run.
pub(super) struct Transferable {
    name: &'static str,
    interface: Rc<dyn SharedInterface>,
}

impl Transferable {
    /// The interface that can transfer `object`, if one claims it.
    pub(super) fn find(ctx: Ctx<'_>, object: &Object<'_>) -> Result<Option<Self>> {
        for registered in registered_interfaces(ctx)? {
            if registered.interface.is_transferable(ctx, object)? {
                return Ok(Some(Self {
                    name: registered.name,
                    interface: registered.interface,
                }));
            }
        }

        Ok(None)
    }

    /// Run the transfer steps of `object`, and return its data holder.
    pub(super) fn transfer(&self, ctx: Ctx<'_>, object: &Object<'_>) -> Result<Carried> {
        Ok(Carried::Interface {
            name: self.name,
            state: self.interface.transfer(ctx, object)?,
        })
    }
}

/// The state that a SharedArrayBuffer shares with another runtime, if it can be shared.
pub(super) fn share_buffer(ctx: Ctx<'_>, buffer: Gc<ArrayBuffer>) -> Result<Option<Carried>> {
    let store = buffer.with_data_block(|block| match &block.byte_buffer {
        libjs_sys::libjs_rust::api::DataBlockStorage::Shared(store) => Some(Arc::clone(store)),
        _ => None,
    });

    if let Some(store) = store {
        return Ok(Some(Carried::Store(store)));
    }

    for registered in registered_interfaces(ctx)? {
        if let Some(state) = registered.interface.share_buffer(ctx, buffer) {
            return Ok(Some(Carried::Interface {
                name: registered.name,
                state,
            }));
        }
    }

    Ok(None)
}

/// A new object in `ctx` over carried interface state. Returns `None` when the runtime has
/// not registered the interface.
pub(super) fn revive_object<'js>(ctx: Ctx<'js>, carried: &Carried) -> Result<Option<Value<'js>>> {
    let Carried::Interface { name, state } = carried else {
        return Ok(None);
    };
    let Some(interface) = registered_interface(ctx, name)? else {
        return Ok(None);
    };

    interface.revive(ctx, state).map(Some)
}

/// A new SharedArrayBuffer in `ctx` over carried bytes.
pub(super) fn revive_buffer(
    ctx: Ctx<'_>,
    carried: &Carried,
    growable: bool,
) -> Result<Option<Gc<ArrayBuffer>>> {
    match carried {
        Carried::Store(store) if !growable => Ok(Some(ArrayBuffer::create_from_shared_store(
            ctx.vm(),
            ctx.realm()?,
            Arc::clone(store),
        ))),
        Carried::Store(_) => Ok(None),
        Carried::Interface { name, state } => match registered_interface(ctx, name)? {
            Some(interface) => interface.revive_buffer(ctx, state, growable),
            None => Ok(None),
        },
    }
}
