//! The guest's descriptors, as uvwasi's src/fd_table.c keeps them.

use std::fs::File;

use super::{
    abi::*,
    host::{self, HostResult},
    path,
};

pub struct Entry {
    pub file: File,
    /// The guest path: the mapped path of a preopen, or the host path of an opened file.
    pub path: Vec<u8>,
    pub real_path: Vec<u8>,
    /// The normalized guest path, which guest paths relative to this entry start from.
    pub normalized_path: Vec<u8>,
    pub filetype: Filetype,
    pub rights_base: Rights,
    pub rights_inheriting: Rights,
    pub preopen: bool,
}

impl Entry {
    pub fn new(file: File, path: Vec<u8>, real_path: Vec<u8>, filetype: Filetype) -> Self {
        let normalized_path = path::normalize(&path);

        Self {
            file,
            path,
            real_path,
            normalized_path,
            filetype,
            rights_base: 0,
            rights_inheriting: 0,
            preopen: false,
        }
    }
}

/// The access mode of a host descriptor, which limits its read and write rights.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Access {
    ReadOnly,
    WriteOnly,
    ReadWrite,
}

/// uvwasi__get_rights(): the most rights a descriptor of a file type can have.
pub fn max_rights(file: &File, access: Access, filetype: Filetype) -> HostResult<(Rights, Rights)> {
    let (mut base, inheriting) = match filetype {
        FILETYPE_UNKNOWN => return Err(EINVAL),
        FILETYPE_REGULAR_FILE => (RIGHTS_REGULAR_FILE_BASE, RIGHTS_REGULAR_FILE_INHERITING),
        FILETYPE_DIRECTORY => (RIGHTS_DIRECTORY_BASE, RIGHTS_DIRECTORY_INHERITING),
        FILETYPE_SOCKET_STREAM | FILETYPE_SOCKET_DGRAM => {
            (RIGHTS_SOCKET_BASE, RIGHTS_SOCKET_INHERITING)
        }
        FILETYPE_CHARACTER_DEVICE if host::is_tty(file) => (RIGHTS_TTY_BASE, RIGHTS_TTY_INHERITING),
        FILETYPE_CHARACTER_DEVICE => (
            RIGHTS_CHARACTER_DEVICE_BASE,
            RIGHTS_CHARACTER_DEVICE_INHERITING,
        ),
        FILETYPE_BLOCK_DEVICE => (RIGHTS_BLOCK_DEVICE_BASE, RIGHTS_BLOCK_DEVICE_INHERITING),
        _ => (0, 0),
    };

    match access {
        Access::ReadOnly => base &= !RIGHT_FD_WRITE,
        Access::WriteOnly => base &= !RIGHT_FD_READ,
        Access::ReadWrite => {}
    }

    Ok((base, inheriting))
}

pub struct FdTable {
    slots: Vec<Option<Entry>>,
    used: usize,
}

impl FdTable {
    /// A table with room for the standard descriptors, which grows by doubling.
    pub fn new() -> Self {
        Self {
            slots: (0..3).map(|_| None).collect(),
            used: 0,
        }
    }

    /// Insert at the lowest free descriptor.
    pub fn insert(&mut self, entry: Entry) -> u32 {
        let index = if self.used >= self.slots.len() {
            let index = self.slots.len();
            self.slots.resize_with(index * 2, || None);
            index
        } else {
            self.slots
                .iter()
                .position(Option::is_none)
                .unwrap_or(self.slots.len())
        };

        self.slots[index] = Some(entry);
        self.used += 1;
        index as u32
    }

    fn slot(&self, fd: u32) -> HostResult<&Entry> {
        self.slots
            .get(fd as usize)
            .and_then(Option::as_ref)
            .ok_or(EBADF)
    }

    fn check(entry: &Entry, base: Rights, inheriting: Rights) -> HostResult<()> {
        if !entry.rights_base & base != 0 || !entry.rights_inheriting & inheriting != 0 {
            return Err(ENOTCAPABLE);
        }

        Ok(())
    }

    /// The entry of a descriptor that has the rights, as uvwasi_fd_table_get() finds it.
    pub fn get(&self, fd: u32, base: Rights, inheriting: Rights) -> HostResult<&Entry> {
        let entry = self.slot(fd)?;
        Self::check(entry, base, inheriting)?;

        Ok(entry)
    }

    pub fn get_mut(&mut self, fd: u32, base: Rights, inheriting: Rights) -> HostResult<&mut Entry> {
        let entry = self
            .slots
            .get_mut(fd as usize)
            .and_then(Option::as_mut)
            .ok_or(EBADF)?;
        Self::check(entry, base, inheriting)?;

        Ok(entry)
    }

    pub fn remove(&mut self, fd: u32) -> HostResult<Entry> {
        let entry = self
            .slots
            .get_mut(fd as usize)
            .and_then(Option::take)
            .ok_or(EBADF)?;
        self.used -= 1;

        Ok(entry)
    }

    /// uvwasi_fd_table_renumber(): close `to` and move `from` there.
    pub fn renumber(&mut self, to: u32, from: u32) -> HostResult<()> {
        if to == from {
            return Ok(());
        }
        self.slot(to)?;
        self.slot(from)?;

        let source = self.remove(from)?;
        let replaced = self.slots[to as usize].replace(source);
        if let Some(replaced) = replaced {
            host::close(replaced.file)?;
        }

        Ok(())
    }
}
