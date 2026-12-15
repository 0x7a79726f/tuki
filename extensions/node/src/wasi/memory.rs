//! The guest's linear memory during one WASI call.
//!
//! WASI structures are little endian and may be unaligned. A shared memory can change
//! under another thread at any time, so bytes are only copied through raw pointers.

use super::abi::{EOVERFLOW, Errno, SIZE_IOVEC};

pub struct GuestMemory {
    base: *mut u8,
    len: usize,
}

/// A guest buffer that passed its bounds check.
#[derive(Clone, Copy)]
pub struct Buffer {
    pub offset: usize,
    pub len: usize,
}

impl GuestMemory {
    /// # Safety
    ///
    /// `base` must point to `len` bytes that stay mapped for the lifetime of the view.
    pub unsafe fn new(base: *mut u8, len: usize) -> Self {
        Self { base, len }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    /// Node's `CHECK_BOUNDS_OR_RETURN`: the range must start inside memory, even when it
    /// is empty, and must not run past its end.
    pub fn check(&self, offset: u32, size: u64) -> Result<Buffer, Errno> {
        let offset = offset as usize;
        if self.len <= offset || size > (self.len - offset) as u64 {
            return Err(EOVERFLOW);
        }

        Ok(Buffer {
            offset,
            len: size as usize,
        })
    }

    fn range(&self, offset: usize, len: usize) -> Result<*mut u8, Errno> {
        match offset.checked_add(len) {
            Some(end) if end <= self.len => Ok(unsafe { self.base.add(offset) }),
            _ => Err(EOVERFLOW),
        }
    }

    /// The address of a checked buffer, for host calls that read or write it directly.
    pub fn pointer(&self, buffer: Buffer) -> Result<*mut u8, Errno> {
        self.range(buffer.offset, buffer.len)
    }

    pub fn read_bytes(&self, offset: usize, len: usize) -> Result<Vec<u8>, Errno> {
        let source = self.range(offset, len)?;
        let mut bytes = vec![0; len];
        // SAFETY: The range is inside the mapped memory.
        unsafe { std::ptr::copy_nonoverlapping(source, bytes.as_mut_ptr(), len) };

        Ok(bytes)
    }

    pub fn write_bytes(&self, offset: usize, bytes: &[u8]) -> Result<(), Errno> {
        let target = self.range(offset, bytes.len())?;
        // SAFETY: The range is inside the mapped memory.
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), target, bytes.len()) };

        Ok(())
    }

    pub fn read_u8(&self, offset: usize) -> Result<u8, Errno> {
        Ok(unsafe { self.range(offset, 1)?.read() })
    }

    pub fn read_u16(&self, offset: usize) -> Result<u16, Errno> {
        let pointer = self.range(offset, 2)?.cast::<[u8; 2]>();
        Ok(u16::from_le_bytes(unsafe { pointer.read_unaligned() }))
    }

    pub fn read_u32(&self, offset: usize) -> Result<u32, Errno> {
        let pointer = self.range(offset, 4)?.cast::<[u8; 4]>();
        Ok(u32::from_le_bytes(unsafe { pointer.read_unaligned() }))
    }

    pub fn read_u64(&self, offset: usize) -> Result<u64, Errno> {
        let pointer = self.range(offset, 8)?.cast::<[u8; 8]>();
        Ok(u64::from_le_bytes(unsafe { pointer.read_unaligned() }))
    }

    pub fn write_u8(&self, offset: usize, value: u8) -> Result<(), Errno> {
        self.write_bytes(offset, &[value])
    }

    pub fn write_u16(&self, offset: usize, value: u16) -> Result<(), Errno> {
        self.write_bytes(offset, &value.to_le_bytes())
    }

    pub fn write_u32(&self, offset: usize, value: u32) -> Result<(), Errno> {
        self.write_bytes(offset, &value.to_le_bytes())
    }

    pub fn write_u64(&self, offset: usize, value: u64) -> Result<(), Errno> {
        self.write_bytes(offset, &value.to_le_bytes())
    }

    /// The buffers of an `iovec` or `ciovec` array, checking the array and each buffer
    /// as uvwasi_serdes_readv_iovec_t() does.
    pub fn iovecs(&self, pointer: u32, count: u32) -> Result<Vec<Buffer>, Errno> {
        let array = self.check(pointer, u64::from(count) * SIZE_IOVEC)?;
        let mut buffers = Vec::with_capacity(count as usize);

        for index in 0..count as usize {
            let entry = array.offset + index * SIZE_IOVEC as usize;
            let buffer = self.read_u32(entry)?;
            let len = self.read_u32(entry + 4)?;

            buffers.push(self.check(buffer, u64::from(len))?);
        }

        Ok(buffers)
    }
}
