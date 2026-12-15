//! The WASI preview 1 syscalls. Each one checks its guest buffers as node_wasi.cc does,
//! then behaves as the uvwasi function it is named after, so errors come in the same
//! order and with the same numbers as in Node.
//!
//! Arguments that uvwasi declares narrower than the 32-bit values Node passes, such as
//! flags and advice, are truncated the same way.

use std::time::Duration;

use super::{
    Wasi,
    abi::*,
    host::{self, HostResult, OpenFlags, PollRequest, Stat},
    memory::{Buffer, GuestMemory},
    path,
    table::{Access, Entry, max_rights},
};

type Outcome = HostResult<()>;

fn write_filestat(memory: &GuestMemory, offset: usize, stat: &Stat) -> Outcome {
    memory.write_u64(offset, stat.dev)?;
    memory.write_u64(offset + 8, stat.ino)?;
    memory.write_u8(offset + 16, stat.filetype)?;
    memory.write_u64(offset + 24, stat.nlink)?;
    memory.write_u64(offset + 32, stat.size)?;
    memory.write_u64(offset + 40, stat.atim)?;
    memory.write_u64(offset + 48, stat.mtim)?;
    memory.write_u64(offset + 56, stat.ctim)
}

fn valid_fstflags(flags: u16) -> bool {
    let known =
        FILESTAT_SET_ATIM | FILESTAT_SET_ATIM_NOW | FILESTAT_SET_MTIM | FILESTAT_SET_MTIM_NOW;
    let both_atime = FILESTAT_SET_ATIM | FILESTAT_SET_ATIM_NOW;
    let both_mtime = FILESTAT_SET_MTIM | FILESTAT_SET_MTIM_NOW;

    flags & !known == 0 && flags & both_atime != both_atime && flags & both_mtime != both_mtime
}

/// uvwasi__get_filestat_set_times(): the access and modification times in whole seconds,
/// taking omitted times from the file's current status.
fn set_times(
    atim: u64,
    mtim: u64,
    flags: u16,
    current: impl FnOnce() -> HostResult<Stat>,
) -> HostResult<(u64, u64)> {
    let now = if flags & (FILESTAT_SET_ATIM_NOW | FILESTAT_SET_MTIM_NOW) != 0 {
        host::realtime()?
    } else {
        0
    };
    let sets_atime = flags & (FILESTAT_SET_ATIM | FILESTAT_SET_ATIM_NOW) != 0;
    let sets_mtime = flags & (FILESTAT_SET_MTIM | FILESTAT_SET_MTIM_NOW) != 0;
    let stat = if sets_atime && sets_mtime {
        Stat::default()
    } else {
        current()?
    };

    let pick = |now_flag: u16, set_flag: u16, given: u64, existing: u64| {
        if flags & now_flag != 0 {
            now / NANOS_PER_SEC
        } else if flags & set_flag != 0 {
            given / NANOS_PER_SEC
        } else {
            existing / NANOS_PER_SEC
        }
    };

    Ok((
        pick(FILESTAT_SET_ATIM_NOW, FILESTAT_SET_ATIM, atim, stat.atim),
        pick(FILESTAT_SET_MTIM_NOW, FILESTAT_SET_MTIM, mtim, stat.mtim),
    ))
}

/// A path argument: the guest bytes after its bounds check.
fn guest_path(memory: &GuestMemory, pointer: u32, len: u32) -> HostResult<Vec<u8>> {
    let buffer = memory.check(pointer, u64::from(len))?;
    memory.read_bytes(buffer.offset, buffer.len)
}

fn resolve(entry: &Entry, path: &[u8], flags: u32) -> HostResult<std::path::PathBuf> {
    path::resolve(entry, path, flags).map(|resolved| host::host_path(&resolved))
}

/// Strings laid out as uvwasi keeps the arguments and the environment: one buffer of
/// NUL-terminated strings.
pub struct Strings {
    buffer: Vec<u8>,
    offsets: Vec<u32>,
}

impl Strings {
    /// C strings end at their first NUL, as Node's copies of them do.
    pub fn new(values: &[String]) -> Self {
        let mut buffer = Vec::new();
        let mut offsets = Vec::with_capacity(values.len());

        for value in values {
            let bytes = value.as_bytes();
            let end = bytes
                .iter()
                .position(|byte| *byte == 0)
                .unwrap_or(bytes.len());

            offsets.push(buffer.len() as u32);
            buffer.extend_from_slice(&bytes[..end]);
            buffer.push(0);
        }

        Self { buffer, offsets }
    }

    fn get(&self, memory: &GuestMemory, pointers: u32, buffer: u32) -> Outcome {
        let target = memory.check(buffer, self.buffer.len() as u64)?;
        let list = memory.check(pointers, self.offsets.len() as u64 * 4)?;

        memory.write_bytes(target.offset, &self.buffer)?;
        for (index, offset) in self.offsets.iter().enumerate() {
            memory.write_u32(list.offset + index * 4, buffer.wrapping_add(*offset))?;
        }

        Ok(())
    }

    fn sizes(&self, memory: &GuestMemory, count: u32, size: u32) -> Outcome {
        let count = memory.check(count, 4)?;
        let size = memory.check(size, 4)?;

        memory.write_u32(count.offset, self.offsets.len() as u32)?;
        memory.write_u32(size.offset, self.buffer.len() as u32)
    }
}

/// One fd subscription of poll_oneoff().
struct FdEvent {
    userdata: u64,
    kind: u8,
    fd: u32,
    error: Errno,
    /// The index of the descriptor's poll request, unless it is not polled.
    request: Option<usize>,
}

impl Wasi {
    pub fn args_get(&self, memory: &GuestMemory, argv: u32, buffer: u32) -> Outcome {
        self.argv.get(memory, argv, buffer)
    }

    pub fn args_sizes_get(&self, memory: &GuestMemory, count: u32, size: u32) -> Outcome {
        self.argv.sizes(memory, count, size)
    }

    pub fn environ_get(&self, memory: &GuestMemory, environ: u32, buffer: u32) -> Outcome {
        self.environ.get(memory, environ, buffer)
    }

    pub fn environ_sizes_get(&self, memory: &GuestMemory, count: u32, size: u32) -> Outcome {
        self.environ.sizes(memory, count, size)
    }

    pub fn clock_res_get(&self, memory: &GuestMemory, clock: u32, resolution: u32) -> Outcome {
        let target = memory.check(resolution, 8)?;
        let value = match clock {
            CLOCK_MONOTONIC | CLOCK_REALTIME => 1,
            CLOCK_PROCESS_CPUTIME_ID => host::process_cputime_resolution()?,
            CLOCK_THREAD_CPUTIME_ID => host::thread_cputime_resolution()?,
            _ => return Err(EINVAL),
        };

        memory.write_u64(target.offset, value)
    }

    pub fn clock_time_get(&self, memory: &GuestMemory, clock: u32, time: u32) -> Outcome {
        let target = memory.check(time, 8)?;
        let value = match clock {
            CLOCK_MONOTONIC => host::monotonic()?,
            CLOCK_REALTIME => host::realtime()?,
            CLOCK_PROCESS_CPUTIME_ID => host::process_cputime()?,
            CLOCK_THREAD_CPUTIME_ID => host::thread_cputime()?,
            _ => return Err(EINVAL),
        };

        memory.write_u64(target.offset, value)
    }

    pub fn fd_advise(&self, fd: u32, offset: u64, len: u64, advice: u32) -> Outcome {
        let advice = advice as u8;
        if advice > ADVICE_NOREUSE {
            return Err(EINVAL);
        }

        let entry = self.table.get(fd, RIGHT_FD_ADVISE, 0)?;
        if host::fstat(&entry.file)?.filetype == FILETYPE_DIRECTORY {
            return Err(EBADF);
        }

        host::advise(&entry.file, offset, len, advice)
    }

    pub fn fd_allocate(&self, fd: u32, offset: u64, len: u64) -> Outcome {
        let entry = self.table.get(fd, RIGHT_FD_ALLOCATE, 0)?;
        host::allocate(&entry.file, offset, len)
    }

    pub fn fd_close(&mut self, fd: u32) -> Outcome {
        let entry = self.table.remove(fd)?;
        host::close(entry.file)
    }

    pub fn fd_datasync(&self, fd: u32) -> Outcome {
        host::datasync(&self.table.get(fd, RIGHT_FD_DATASYNC, 0)?.file)
    }

    pub fn fd_sync(&self, fd: u32) -> Outcome {
        host::sync(&self.table.get(fd, RIGHT_FD_SYNC, 0)?.file)
    }

    pub fn fd_fdstat_get(&self, memory: &GuestMemory, fd: u32, buffer: u32) -> Outcome {
        let target = memory.check(buffer, SIZE_FDSTAT)?;
        let entry = self.table.get(fd, 0, 0)?;
        let flags = host::fdflags(&entry.file)?;

        memory.write_u8(target.offset, entry.filetype)?;
        memory.write_u16(target.offset + 2, flags)?;
        memory.write_u64(target.offset + 8, entry.rights_base)?;
        memory.write_u64(target.offset + 16, entry.rights_inheriting)
    }

    pub fn fd_fdstat_set_flags(&self, fd: u32, flags: u32) -> Outcome {
        if !host::SET_FDFLAGS_SUPPORTED {
            return Err(ENOSYS);
        }

        let entry = self.table.get(fd, RIGHT_FD_FDSTAT_SET_FLAGS, 0)?;
        host::set_fdflags(&entry.file, flags as u16)
    }

    pub fn fd_fdstat_set_rights(&mut self, fd: u32, base: Rights, inheriting: Rights) -> Outcome {
        let entry = self.table.get_mut(fd, 0, 0)?;
        // Rights can only be dropped.
        if base | entry.rights_base > entry.rights_base
            || inheriting | entry.rights_inheriting > entry.rights_inheriting
        {
            return Err(ENOTCAPABLE);
        }

        entry.rights_base = base;
        entry.rights_inheriting = inheriting;
        Ok(())
    }

    pub fn fd_filestat_get(&self, memory: &GuestMemory, fd: u32, buffer: u32) -> Outcome {
        let target = memory.check(buffer, SIZE_FILESTAT)?;
        let entry = self.table.get(fd, RIGHT_FD_FILESTAT_GET, 0)?;

        write_filestat(memory, target.offset, &host::fstat(&entry.file)?)
    }

    pub fn fd_filestat_set_size(&self, fd: u32, size: u64) -> Outcome {
        let entry = self.table.get(fd, RIGHT_FD_FILESTAT_SET_SIZE, 0)?;
        host::set_size(&entry.file, size)
    }

    pub fn fd_filestat_set_times(&self, fd: u32, atim: u64, mtim: u64, flags: u32) -> Outcome {
        let flags = flags as u16;
        if !valid_fstflags(flags) {
            return Err(EINVAL);
        }

        let entry = self.table.get(fd, RIGHT_FD_FILESTAT_SET_TIMES, 0)?;
        let (atime, mtime) = set_times(atim, mtim, flags, || host::fstat(&entry.file))?;

        host::set_file_times(&entry.file, atime, mtime)
    }

    #[allow(clippy::too_many_arguments)]
    fn transfer(
        &self,
        memory: &GuestMemory,
        fd: u32,
        iovs: u32,
        iovs_len: u32,
        offset: Option<u64>,
        result: u32,
        write: bool,
    ) -> Outcome {
        memory.check(iovs, u64::from(iovs_len) * SIZE_IOVEC)?;
        let target = memory.check(result, 4)?;
        let buffers = memory.iovecs(iovs, iovs_len)?;
        if offset.is_some_and(|offset| offset > i64::MAX as u64) {
            return Err(EINVAL);
        }

        let mut rights = if write { RIGHT_FD_WRITE } else { RIGHT_FD_READ };
        if offset.is_some() {
            rights |= RIGHT_FD_SEEK;
        }
        let entry = self.table.get(fd, rights, 0)?;

        // libuv rejects empty requests, so uvwasi completes them itself.
        let count = if buffers.is_empty() {
            0
        } else if write {
            host::write(&entry.file, memory, &buffers, offset)?
        } else {
            host::read(&entry.file, memory, &buffers, offset)?
        };

        memory.write_u32(target.offset, count as u32)
    }

    pub fn fd_read(
        &self,
        memory: &GuestMemory,
        fd: u32,
        iovs: u32,
        len: u32,
        nread: u32,
    ) -> Outcome {
        self.transfer(memory, fd, iovs, len, None, nread, false)
    }

    pub fn fd_write(
        &self,
        memory: &GuestMemory,
        fd: u32,
        iovs: u32,
        len: u32,
        written: u32,
    ) -> Outcome {
        self.transfer(memory, fd, iovs, len, None, written, true)
    }

    pub fn fd_pread(
        &self,
        memory: &GuestMemory,
        fd: u32,
        iovs: u32,
        len: u32,
        offset: u64,
        nread: u32,
    ) -> Outcome {
        self.transfer(memory, fd, iovs, len, Some(offset), nread, false)
    }

    pub fn fd_pwrite(
        &self,
        memory: &GuestMemory,
        fd: u32,
        iovs: u32,
        len: u32,
        offset: u64,
        written: u32,
    ) -> Outcome {
        self.transfer(memory, fd, iovs, len, Some(offset), written, true)
    }

    pub fn fd_prestat_get(&self, memory: &GuestMemory, fd: u32, buffer: u32) -> Outcome {
        let target = memory.check(buffer, SIZE_PRESTAT)?;
        let entry = self.table.get(fd, 0, 0)?;
        if !entry.preopen {
            return Err(EINVAL);
        }

        memory.write_u8(target.offset, PREOPENTYPE_DIR)?;
        memory.write_u32(target.offset + 4, entry.path.len() as u32)
    }

    pub fn fd_prestat_dir_name(
        &self,
        memory: &GuestMemory,
        fd: u32,
        path: u32,
        len: u32,
    ) -> Outcome {
        let target = memory.check(path, u64::from(len))?;
        let entry = self.table.get(fd, 0, 0)?;
        if !entry.preopen {
            return Err(EBADF);
        }
        if entry.path.len() > target.len {
            return Err(ENOBUFS);
        }

        memory.write_bytes(target.offset, &entry.path)
    }

    pub fn fd_readdir(
        &self,
        memory: &GuestMemory,
        fd: u32,
        buffer: u32,
        len: u32,
        cookie: u64,
        bufused: u32,
    ) -> Outcome {
        let target = memory.check(buffer, u64::from(len))?;
        let used_target = memory.check(bufused, 4)?;
        if !host::READDIR_SUPPORTED {
            return Err(ENOSYS);
        }

        let entry = self.table.get(fd, RIGHT_FD_READDIR, 0)?;
        let entries = host::read_dir(&host::host_path(&entry.real_path))?;
        let skipped = cookie.min(entries.len() as u64) as usize;
        let mut current = skipped as u64;
        let mut used = 0;

        for dirent in &entries[skipped..] {
            current += 1;
            if SIZE_DIRENT + used > target.len {
                // A full buffer tells the guest that more entries remain.
                used = target.len;
                break;
            }

            let header = target.offset + used;
            memory.write_u64(header, current)?;
            memory.write_u64(header + 8, 0)?;
            memory.write_u32(header + 16, dirent.name.len() as u32)?;
            memory.write_u8(header + 20, dirent.filetype)?;
            used += SIZE_DIRENT;

            let copied = dirent.name.len().min(target.len - used);
            memory.write_bytes(target.offset + used, &dirent.name[..copied])?;
            used += copied;
            if used == target.len {
                break;
            }
        }

        memory.write_u32(used_target.offset, used as u32)
    }

    pub fn fd_renumber(&mut self, from: u32, to: u32) -> Outcome {
        self.table.renumber(to, from)
    }

    pub fn fd_seek(
        &self,
        memory: &GuestMemory,
        fd: u32,
        offset: i64,
        whence: u32,
        result: u32,
    ) -> Outcome {
        let target = memory.check(result, 8)?;
        let entry = self.table.get(fd, RIGHT_FD_SEEK, 0)?;
        let position = host::seek(&entry.file, offset, whence as u8)?;

        memory.write_u64(target.offset, position)
    }

    pub fn fd_tell(&self, memory: &GuestMemory, fd: u32, result: u32) -> Outcome {
        let target = memory.check(result, 8)?;
        let entry = self.table.get(fd, RIGHT_FD_TELL, 0)?;
        let position = host::seek(&entry.file, 0, WHENCE_CUR)?;

        memory.write_u64(target.offset, position)
    }

    pub fn path_create_directory(
        &self,
        memory: &GuestMemory,
        fd: u32,
        path: u32,
        len: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let entry = self.table.get(fd, RIGHT_PATH_CREATE_DIRECTORY, 0)?;

        host::create_directory(&resolve(entry, &path, 0)?)
    }

    pub fn path_filestat_get(
        &self,
        memory: &GuestMemory,
        fd: u32,
        flags: u32,
        path: u32,
        len: u32,
        buffer: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let target = memory.check(buffer, SIZE_FILESTAT)?;
        let entry = self.table.get(fd, RIGHT_PATH_FILESTAT_GET, 0)?;
        let stat = host::lstat(&resolve(entry, &path, flags)?)?;

        write_filestat(memory, target.offset, &stat)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn path_filestat_set_times(
        &self,
        memory: &GuestMemory,
        fd: u32,
        flags: u32,
        path: u32,
        len: u32,
        atim: u64,
        mtim: u64,
        fst_flags: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let entry = self.table.get(fd, RIGHT_PATH_FILESTAT_SET_TIMES, 0)?;
        let fst_flags = fst_flags as u16;
        if !valid_fstflags(fst_flags) {
            return Err(EINVAL);
        }

        let resolved = resolve(entry, &path, flags)?;
        let (atime, mtime) = set_times(atim, mtim, fst_flags, || host::lstat(&resolved))?;

        host::set_path_times(&resolved, atime, mtime)
    }

    /// The entries of the two descriptors of a link or rename. When they are the same
    /// descriptor, it needs both rights.
    fn pair(
        &self,
        old_fd: u32,
        new_fd: u32,
        source: Rights,
        target: Rights,
    ) -> HostResult<(&Entry, &Entry)> {
        if old_fd == new_fd {
            let entry = self.table.get(old_fd, source | target, 0)?;
            return Ok((entry, entry));
        }

        Ok((
            self.table.get(old_fd, source, 0)?,
            self.table.get(new_fd, target, 0)?,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn path_link(
        &self,
        memory: &GuestMemory,
        old_fd: u32,
        old_flags: u32,
        old_path: u32,
        old_len: u32,
        new_fd: u32,
        new_path: u32,
        new_len: u32,
    ) -> Outcome {
        let old_path = guest_path(memory, old_path, old_len)?;
        let new_path = guest_path(memory, new_path, new_len)?;
        let (old_entry, new_entry) = self.pair(
            old_fd,
            new_fd,
            RIGHT_PATH_LINK_SOURCE,
            RIGHT_PATH_LINK_TARGET,
        )?;
        let from = resolve(old_entry, &old_path, old_flags)?;
        let to = resolve(new_entry, &new_path, 0)?;

        host::link(&from, &to)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn path_open(
        &mut self,
        memory: &GuestMemory,
        dirfd: u32,
        dirflags: u32,
        path: u32,
        len: u32,
        oflags: u32,
        base: Rights,
        inheriting: Rights,
        fdflags: u32,
        result: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let target = memory.check(result, 4)?;
        let oflags = oflags as u16;
        let fdflags = fdflags as u16;

        let read = base & (RIGHT_FD_READ | RIGHT_FD_READDIR) != 0;
        let write = base
            & (RIGHT_FD_DATASYNC | RIGHT_FD_WRITE | RIGHT_FD_ALLOCATE | RIGHT_FD_FILESTAT_SET_SIZE)
            != 0;
        let flags = OpenFlags {
            read,
            write,
            create: oflags & O_CREAT != 0,
            directory: oflags & O_DIRECTORY != 0,
            exclusive: oflags & O_EXCL != 0,
            truncate: oflags & O_TRUNC != 0,
            append: fdflags & FDFLAG_APPEND != 0,
            dsync: fdflags & FDFLAG_DSYNC != 0,
            nonblock: fdflags & FDFLAG_NONBLOCK != 0,
            rsync: fdflags & FDFLAG_RSYNC != 0,
            sync: fdflags & FDFLAG_SYNC != 0,
        };

        let mut needed_base = RIGHT_PATH_OPEN;
        let mut needed_inheriting = base | inheriting;
        if flags.create {
            needed_base |= RIGHT_PATH_CREATE_FILE;
        }
        if flags.truncate {
            needed_base |= RIGHT_PATH_FILESTAT_SET_SIZE;
        }
        if flags.dsync {
            needed_inheriting |= RIGHT_FD_DATASYNC;
        }
        if flags.rsync || flags.sync {
            needed_inheriting |= RIGHT_FD_SYNC;
        }
        if write && !flags.append && !flags.truncate {
            needed_inheriting |= RIGHT_FD_SEEK;
        }

        let directory = self.table.get(dirfd, needed_base, needed_inheriting)?;
        let resolved = path::resolve(directory, &path, dirflags)?;
        let file = host::open(&host::host_path(&resolved), &flags)?;

        let opened = (|| {
            let filetype = host::filetype(&file)?;
            let ends_with_slash = resolved.last() == Some(&b'/');
            if filetype != FILETYPE_DIRECTORY && (flags.directory || ends_with_slash) {
                return Err(ENOTDIR);
            }

            let access = match (read, write) {
                (_, false) => Access::ReadOnly,
                (false, true) => Access::WriteOnly,
                (true, true) => Access::ReadWrite,
            };
            let (max_base, max_inheriting) = max_rights(&file, access, filetype)?;
            Ok((filetype, max_base, max_inheriting))
        })();
        let (filetype, max_base, max_inheriting) = match opened {
            Ok(opened) => opened,
            Err(error) => {
                // The error that made the open fail is the one to report.
                let _ = host::close(file);
                return Err(error);
            }
        };

        let mut entry = Entry::new(file, resolved.clone(), resolved, filetype);
        entry.rights_base = base & max_base;
        entry.rights_inheriting = inheriting & max_inheriting;
        let fd = self.table.insert(entry);

        memory.write_u32(target.offset, fd)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn path_readlink(
        &self,
        memory: &GuestMemory,
        fd: u32,
        path: u32,
        len: u32,
        buffer: u32,
        buffer_len: u32,
        bufused: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let target = memory.check(buffer, u64::from(buffer_len))?;
        let used_target = memory.check(bufused, 4)?;
        let entry = self.table.get(fd, RIGHT_PATH_READLINK, 0)?;
        let link = host::readlink(&resolve(entry, &path, 0)?)?;

        // The target is written with a NUL, which the guest's buffer must have room for.
        if link.len() >= target.len {
            return Err(ENOBUFS);
        }
        memory.write_bytes(target.offset, &link)?;
        memory.write_u8(target.offset + link.len(), 0)?;
        memory.write_u32(used_target.offset, link.len() as u32)
    }

    pub fn path_remove_directory(
        &self,
        memory: &GuestMemory,
        fd: u32,
        path: u32,
        len: u32,
    ) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let entry = self.table.get(fd, RIGHT_PATH_REMOVE_DIRECTORY, 0)?;

        host::remove_directory(&resolve(entry, &path, 0)?)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn path_rename(
        &self,
        memory: &GuestMemory,
        old_fd: u32,
        old_path: u32,
        old_len: u32,
        new_fd: u32,
        new_path: u32,
        new_len: u32,
    ) -> Outcome {
        let old_path = guest_path(memory, old_path, old_len)?;
        let new_path = guest_path(memory, new_path, new_len)?;
        let (old_entry, new_entry) = self.pair(
            old_fd,
            new_fd,
            RIGHT_PATH_RENAME_SOURCE,
            RIGHT_PATH_RENAME_TARGET,
        )?;
        let from = resolve(old_entry, &old_path, 0)?;
        let to = resolve(new_entry, &new_path, 0)?;

        host::rename(&from, &to)
    }

    pub fn path_symlink(
        &self,
        memory: &GuestMemory,
        old_path: u32,
        old_len: u32,
        fd: u32,
        new_path: u32,
        new_len: u32,
    ) -> Outcome {
        let old_path = guest_path(memory, old_path, old_len)?;
        let new_path = guest_path(memory, new_path, new_len)?;
        let entry = self.table.get(fd, RIGHT_PATH_SYMLINK, 0)?;
        if old_path.first() == Some(&b'/') {
            return Err(EPERM);
        }

        // The link target stays as the guest wrote it, but it must resolve inside the
        // descriptor.
        resolve(entry, &old_path, 0)?;
        let link = resolve(entry, &new_path, 0)?;
        let end = old_path
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(old_path.len());

        host::symlink(&old_path[..end], &link)
    }

    pub fn path_unlink_file(&self, memory: &GuestMemory, fd: u32, path: u32, len: u32) -> Outcome {
        let path = guest_path(memory, path, len)?;
        let entry = self.table.get(fd, RIGHT_PATH_UNLINK_FILE, 0)?;

        host::unlink(&resolve(entry, &path, 0)?)
    }

    pub fn poll_oneoff(
        &self,
        memory: &GuestMemory,
        input: u32,
        output: u32,
        count: u32,
        nevents: u32,
    ) -> Outcome {
        let subscriptions = memory.check(input, u64::from(count) * SIZE_SUBSCRIPTION)?;
        let events_target = memory.check(output, u64::from(count) * SIZE_EVENT)?;
        let nevents_target = memory.check(nevents, 4)?;
        if count == 0 {
            return Err(EINVAL);
        }

        let mut timer: Option<(u64, u64)> = None;
        let mut fd_events: Vec<FdEvent> = Vec::new();
        let mut requests: Vec<PollRequest<'_>> = Vec::new();

        for index in 0..count as usize {
            let offset = subscriptions.offset + index * SIZE_SUBSCRIPTION as usize;
            let userdata = memory.read_u64(offset)?;
            let kind = memory.read_u8(offset + 8)?;

            match kind {
                EVENTTYPE_CLOCK => {
                    let timeout = memory.read_u64(offset + 24)?;
                    let flags = memory.read_u16(offset + 40)?;
                    // uvwasi waits for absolute times relative to the wall clock.
                    let timeout = if flags == SUBSCRIPTION_CLOCK_ABSTIME {
                        timeout.saturating_sub(host::realtime()?)
                    } else {
                        timeout
                    };

                    if timer.is_none_or(|(shortest, _)| timeout < shortest) {
                        timer = Some((timeout, userdata));
                    }
                }
                EVENTTYPE_FD_READ | EVENTTYPE_FD_WRITE => {
                    let fd = memory.read_u32(offset + 16)?;
                    let read = kind == EVENTTYPE_FD_READ;
                    let mut event = FdEvent {
                        userdata,
                        kind,
                        fd,
                        error: ESUCCESS,
                        request: None,
                    };

                    // A descriptor is polled once; later subscriptions to it never fire.
                    if !fd_events.iter().any(|other| other.fd == fd) {
                        let access = if read { RIGHT_FD_READ } else { RIGHT_FD_WRITE };
                        match self.table.get(fd, RIGHT_POLL_FD_READWRITE | access, 0) {
                            Ok(entry) => {
                                event.request = Some(requests.len());
                                requests.push(PollRequest {
                                    file: &entry.file,
                                    read,
                                });
                            }
                            Err(EBADF) => event.error = EBADF,
                            Err(error) => return Err(error),
                        }
                    }

                    fd_events.push(event);
                }
                _ => return Err(EINVAL),
            }
        }

        host::check_poll(&requests)?;
        let timeout = timer.map(|(timeout, _)| Duration::from_millis(timeout / 1_000_000));
        let results = if requests.is_empty() {
            // With only unpolled descriptors, the timer does not keep uvwasi waiting.
            if fd_events.is_empty()
                && let Some(timeout) = timeout
            {
                std::thread::sleep(timeout);
            }
            Vec::new()
        } else {
            host::poll(&requests, timeout)?
        };

        let mut events: Vec<(u64, Errno, u8, u16)> = Vec::new();
        if !results.iter().any(host::fired) {
            let userdata = timer.map_or(0, |(_, userdata)| userdata);
            events.push((userdata, ESUCCESS, EVENTTYPE_CLOCK, 0));
        } else {
            for event in &fd_events {
                let result = event
                    .request
                    .map(|index| results[index])
                    .unwrap_or_default();
                let error = if result.error { EIO } else { event.error };

                if error != ESUCCESS {
                    events.push((event.userdata, error, event.kind, 0));
                } else if result.disconnect {
                    events.push((
                        event.userdata,
                        ESUCCESS,
                        event.kind,
                        EVENT_FD_READWRITE_HANGUP,
                    ));
                } else if result.readable || result.writable {
                    events.push((event.userdata, ESUCCESS, event.kind, 0));
                }
            }
        }

        memory.write_u32(nevents_target.offset, events.len() as u32)?;
        // Node writes an event for every subscription, zeroing those that did not fire.
        for index in 0..count as usize {
            let offset = events_target.offset + index * SIZE_EVENT as usize;
            let (userdata, error, kind, flags) = events.get(index).copied().unwrap_or_default();

            memory.write_u64(offset, userdata)?;
            memory.write_u16(offset + 8, error)?;
            memory.write_u8(offset + 10, kind)?;
            if kind == EVENTTYPE_FD_READ || kind == EVENTTYPE_FD_WRITE {
                memory.write_u64(offset + 16, 0)?;
                memory.write_u16(offset + 24, flags)?;
            }
        }

        Ok(())
    }

    pub fn proc_raise(&self, signal: u32) -> Outcome {
        host::raise(signal as u8)
    }

    pub fn random_get(&self, memory: &GuestMemory, buffer: u32, len: u32) -> Outcome {
        let target = memory.check(buffer, u64::from(len))?;
        let mut bytes = vec![0; target.len];
        getrandom::fill(&mut bytes).map_err(|_| EIO)?;

        memory.write_bytes(target.offset, &bytes)
    }

    pub fn sched_yield(&self) -> Outcome {
        std::thread::yield_now();
        Ok(())
    }

    pub fn sock_accept(
        &mut self,
        memory: &GuestMemory,
        fd: u32,
        flags: u32,
        result: u32,
    ) -> Outcome {
        let flags = flags as u16;
        if flags & !FDFLAG_NONBLOCK != 0 {
            return Err(ENOTSUP);
        }

        let entry = self.table.get(fd, RIGHTS_SOCKET_BASE, 0)?;
        let accepted = host::sock_accept(&entry.file, flags & FDFLAG_NONBLOCK != 0)?;
        // uvwasi marks accepted sockets as preopened.
        let mut entry = Entry::new(accepted, Vec::new(), Vec::new(), FILETYPE_SOCKET_STREAM);
        entry.rights_base = RIGHTS_SOCKET_BASE;
        entry.rights_inheriting = RIGHTS_SOCKET_INHERITING;
        entry.preopen = true;
        let fd = self.table.insert(entry);

        memory.write_u32(result as usize, fd)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sock_recv(
        &self,
        memory: &GuestMemory,
        fd: u32,
        data: u32,
        data_len: u32,
        flags: u32,
        datalen: u32,
        roflags: u32,
    ) -> Outcome {
        memory.check(data, u64::from(data_len) * SIZE_IOVEC)?;
        let datalen_target = memory.check(datalen, 4)?;
        let roflags_target = memory.check(roflags, 4)?;
        let buffers: Vec<Buffer> = memory.iovecs(data, data_len)?;
        // Node passes no buffer array at all when it is empty.
        let Some(first) = buffers.first() else {
            return Err(EINVAL);
        };
        if flags as u16 != 0 {
            return Err(ENOTSUP);
        }

        let entry = self.table.get(fd, RIGHTS_SOCKET_BASE, 0)?;
        let received = host::sock_recv(&entry.file, memory, *first)?;

        memory.write_u32(datalen_target.offset, received as u32)?;
        memory.write_u16(roflags_target.offset, 0)
    }

    pub fn sock_send(
        &self,
        memory: &GuestMemory,
        fd: u32,
        data: u32,
        data_len: u32,
        flags: u32,
        datalen: u32,
    ) -> Outcome {
        memory.check(data, u64::from(data_len) * SIZE_IOVEC)?;
        let datalen_target = memory.check(datalen, 4)?;
        let buffers = memory.iovecs(data, data_len)?;
        if buffers.is_empty() || flags as u16 != 0 {
            return Err(EINVAL);
        }

        let entry = self.table.get(fd, RIGHTS_SOCKET_BASE, 0)?;
        let sent = host::sock_send(&entry.file, memory, &buffers)?;

        memory.write_u32(datalen_target.offset, sent as u32)
    }

    pub fn sock_shutdown(&self, fd: u32, how: u32) -> Outcome {
        let how = how as u8;
        if how & !SHUT_WR != 0 {
            return Err(ENOTSUP);
        }

        let entry = self.table.get(fd, RIGHTS_SOCKET_BASE, 0)?;
        if how & SHUT_WR != 0 {
            host::sock_shutdown_write(&entry.file)?;
        }

        Ok(())
    }
}
