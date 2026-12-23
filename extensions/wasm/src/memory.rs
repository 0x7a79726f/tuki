//! Access to the bytes of a `WebAssembly.Memory` for host APIs such as `node:wasi`, which
//! read and write guest memory during the host calls of an instance.

use libjs_sys::libwasm_engine::runtime::{ExternValue, MemoryAddress};
use tuki_core::values::Value;

use crate::entity::{self, Entity};

/// A memory, found from the native handle of a `WebAssembly.Memory`.
///
/// The address stays valid only while something keeps the handle alive, so holders keep
/// the handle (for example in a `Persistent`) as long as they keep this.
#[derive(Clone, Copy)]
pub struct HostMemory(MemoryAddress);

impl HostMemory {
    /// The memory of a native handle, or `None` if the value is not one.
    pub fn from_handle(handle: &Value<'_>) -> Option<Self> {
        match entity::get(handle) {
            Some(Entity::Extern(ExternValue::Memory(address))) => Some(Self(address)),
            _ => None,
        }
    }

    /// The first byte of the memory and its current size, which grows with the memory.
    /// Other threads may access a shared memory at the same time, so callers copy bytes
    /// through the pointer instead of keeping references into it.
    ///
    /// # Safety
    ///
    /// The handle this was found from must still be alive.
    pub unsafe fn region(&self) -> (*mut u8, usize) {
        // SAFETY: The caller keeps the handle, which traces the memory cell, alive.
        let instance = unsafe { self.0.get() };
        let bytes = instance.bytes();

        (bytes.as_ptr().cast_mut(), bytes.len())
    }
}
