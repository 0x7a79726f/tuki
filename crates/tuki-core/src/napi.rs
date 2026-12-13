//! Internal Node-API handle storage. No C ABI is exported yet.
//!
//! A native handle identifies a rooted value, not a LibJS cell or a Rust
//! `Value<'js>`. Native code must never dereference the handle.

use std::{collections::HashMap, ffi::c_void, num::NonZeroUsize};

use crate::values::{Ctx, Persistent, Result, Value};

/// A stack of local handle scopes owned by one environment.
/// IDs are never reused within an arena, even after closing a scope.
pub(crate) struct HandleArena<T> {
    next: usize,
    scopes: Vec<(NonZeroUsize, Vec<NonZeroUsize>)>,
    values: HashMap<NonZeroUsize, T>,
}

impl<T> Default for HandleArena<T> {
    fn default() -> Self {
        Self { next: 0, scopes: Vec::new(), values: HashMap::new() }
    }
}

impl<T> HandleArena<T> {
    fn allocate_id(&mut self) -> Option<NonZeroUsize> {
        self.next = self.next.checked_add(1)?;
        NonZeroUsize::new(self.next)
    }

    pub(crate) fn open_scope(&mut self) -> Option<NonZeroUsize> {
        let id = self.allocate_id()?;
        self.scopes.push((id, Vec::new()));
        Some(id)
    }

    pub(crate) fn insert(&mut self, value: T) -> Option<NonZeroUsize> {
        if self.scopes.is_empty() {
            return None;
        }
        let id = self.allocate_id()?;
        self.scopes.last_mut()?.1.push(id);
        self.values.insert(id, value);
        Some(id)
    }

    pub(crate) fn get(&self, id: NonZeroUsize) -> Option<&T> {
        self.values.get(&id)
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
