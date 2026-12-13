//! Internal Node-API handle storage. The C ABI is implemented in the abi submodule.
//!
//! A native handle identifies a rooted value, not a LibJS cell or a Rust
//! `Value<'js>`. Native code must never dereference the handle.

use std::{collections::HashMap, ffi::c_void, num::NonZeroUsize, sync::atomic::{AtomicUsize, Ordering}};

#[cfg(unix)]
mod abi;
#[cfg(unix)]
pub(crate) use abi::load_addon;

#[cfg(not(unix))]
pub(crate) fn load_addon<'js>(
    _ctx: Ctx<'js>,
    _path: &std::path::Path,
    _exports: Value<'js>,
) -> Result<Value<'js>> {
    Err(crate::values::Error::message("Native addons are not supported on this platform")
        .with_code("ERR_DLOPEN_DISABLED"))
}

static NEXT_ID: AtomicUsize = AtomicUsize::new(1);

fn allocate_id() -> Option<NonZeroUsize> {
    let id = NEXT_ID.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1)).ok()?;
    NonZeroUsize::new(id)
}

use crate::values::{Ctx, Persistent, Result, Value};

/// A stack of local handle scopes owned by one environment.
/// IDs are never reused across environments, even after closing a scope.
pub(crate) struct HandleArena<T> {
    scopes: Vec<(NonZeroUsize, Vec<NonZeroUsize>)>,
    values: HashMap<NonZeroUsize, T>,
}

impl<T> Default for HandleArena<T> {
    fn default() -> Self {
        Self { scopes: Vec::new(), values: HashMap::new() }
    }
}

impl<T> HandleArena<T> {
    pub(crate) fn open_scope(&mut self) -> Option<NonZeroUsize> {
        let id = allocate_id()?;
        self.scopes.push((id, Vec::new()));
        Some(id)
    }

    pub(crate) fn insert(&mut self, value: T) -> Option<NonZeroUsize> {
        if self.scopes.is_empty() {
            return None;
        }
        let id = allocate_id()?;
        self.scopes.last_mut()?.1.push(id);
        self.values.insert(id, value);
        Some(id)
    }

    pub(crate) fn get(&self, id: NonZeroUsize) -> Option<&T> {
        self.values.get(&id)
    }

    fn unwind_to(&mut self, depth: usize) {
        while self.scopes.len() > depth {
            let id = self.scopes.last().unwrap().0;
            self.close_scope(id);
        }
    }

    /// A scope may only be closed in LIFO order.
    pub(crate) fn close_scope(&mut self, id: NonZeroUsize) -> bool {
        if self.scopes.last().map(|scope| scope.0) != Some(id) {
            return false;
        }
        let (_, handles) = self.scopes.pop().expect("scope exists");
        for handle in handles {
            self.values.remove(&handle);
        }
        true
    }
}

/// Local Node-API values retain the existing runtime-managed GC roots.
/// The caller must select the originating environment before looking up a handle.
#[derive(Default)]
pub(crate) struct LocalHandles {
    arena: HandleArena<Persistent>,
}

impl LocalHandles {
    pub(crate) fn open_scope(&mut self) -> Option<NonZeroUsize> {
        self.arena.open_scope()
    }

    pub(crate) fn close_scope(&mut self, id: NonZeroUsize) -> bool {
        self.arena.close_scope(id)
    }

    pub(crate) fn save(&mut self, value: Value<'_>) -> Option<*mut c_void> {
        let id = self.arena.insert(Persistent::save(value))?;
        Some(std::ptr::without_provenance_mut(id.get()))
    }

    pub(crate) fn restore<'js>(
        &self,
        ctx: Ctx<'js>,
        handle: *mut c_void,
    ) -> Result<Option<Value<'js>>> {
        let Some(id) = NonZeroUsize::new(handle.addr()) else {
            return Ok(None);
        };
        self.arena.get(id).map(|value| value.value(ctx)).transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::HandleArena;
    use std::rc::Rc;

    #[test]
    fn nested_scopes_release_only_their_own_values() {
        let mut arena = HandleArena::default();
        let outer = arena.open_scope().unwrap();
        let value = Rc::new(42);
        let first = arena.insert(value.clone()).unwrap();
        let inner = arena.open_scope().unwrap();
        let second = arena.insert(value.clone()).unwrap();
        assert!(!arena.close_scope(outer));
        assert_eq!(Rc::strong_count(&value), 3);
        assert!(arena.close_scope(inner));
        assert!(arena.get(second).is_none());
        assert!(arena.get(first).is_some());
        assert_eq!(Rc::strong_count(&value), 2);
        assert!(arena.close_scope(outer));
        assert_eq!(Rc::strong_count(&value), 1);
        assert!(!arena.close_scope(outer));
    }

    #[test]
    fn foreign_handles_cannot_alias() {
        let mut a = HandleArena::default();
        let mut b = HandleArena::default();
        let first = a.open_scope().unwrap();
        let second = b.open_scope().unwrap();
        let x = a.insert(1).unwrap();
        let y = b.insert(2).unwrap();
        assert_ne!(x, y);
        assert!(a.get(y).is_none());
        assert!(b.get(x).is_none());
        assert!(!a.close_scope(second));
        assert!(a.close_scope(first));
        assert!(b.close_scope(second));
    }

    #[test]
    fn closed_handles_are_not_reused() {
        let mut arena = HandleArena::default();
        assert!(arena.insert(1).is_none());
        let scope = arena.open_scope().unwrap();
        let old = arena.insert(1).unwrap();
        assert!(arena.close_scope(scope));
        let scope = arena.open_scope().unwrap();
        let new = arena.insert(2).unwrap();
        assert_ne!(old, new);
        assert!(arena.get(old).is_none());
        assert_eq!(arena.get(new), Some(&2));
        assert!(arena.close_scope(scope));
    }
}
