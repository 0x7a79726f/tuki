//! `fs.constants`, in the order of `DefineFsConstants` in Node's src/node_constants.cc.

use tuki_core::{
    op,
    values::{Ctx, Object, Result},
};

#[op]
pub fn fs_constants(ctx: Ctx<'_>) -> Result<Object<'_>> {
    let constants = Object::new(ctx)?;

    macro_rules! numbers {
        ($($name:ident = $value:expr),* $(,)?) => {
            $(constants.set(stringify!($name), $value as i32)?;)*
        };
    }

    numbers!(UV_FS_SYMLINK_DIR = 1, UV_FS_SYMLINK_JUNCTION = 2);

    #[cfg(unix)]
    {
        macro_rules! system {
            ($($name:ident),* $(,)?) => {
                $(constants.set(stringify!($name), libc::$name as i32)?;)*
            };
        }

        system!(O_RDONLY, O_WRONLY, O_RDWR);
        dirent_types(&constants)?;
        system!(
            S_IFMT, S_IFREG, S_IFDIR, S_IFCHR, S_IFBLK, S_IFIFO, S_IFLNK, S_IFSOCK, O_CREAT, O_EXCL
        );
        // Windows-only open flags, which are 0 elsewhere.
        numbers!(
            UV_FS_O_FILEMAP = 0,
            UV_FS_O_TEMPORARY = 0,
            UV_FS_O_SHORT_LIVED = 0,
            UV_FS_O_SEQUENTIAL = 0,
            UV_FS_O_RANDOM = 0,
        );
        system!(O_NOCTTY, O_TRUNC, O_APPEND, O_DIRECTORY);
        #[cfg(target_os = "linux")]
        system!(O_NOATIME);
        system!(O_NOFOLLOW, O_SYNC, O_DSYNC);
        #[cfg(target_os = "macos")]
        system!(O_SYMLINK);
        #[cfg(target_os = "linux")]
        system!(O_DIRECT);
        system!(
            O_NONBLOCK, S_IRWXU, S_IRUSR, S_IWUSR, S_IXUSR, S_IRWXG, S_IRGRP, S_IWGRP, S_IXGRP,
            S_IRWXO, S_IROTH, S_IWOTH, S_IXOTH, F_OK, R_OK, W_OK, X_OK
        );
    }

    // libuv's Windows values from include/uv/win.h and the CRT headers.
    #[cfg(windows)]
    {
        numbers!(O_RDONLY = 0x0000, O_WRONLY = 0x0001, O_RDWR = 0x0002);
        dirent_types(&constants)?;
        numbers!(
            S_IFMT = 0xf000,
            S_IFREG = 0x8000,
            S_IFDIR = 0x4000,
            S_IFCHR = 0x2000,
            S_IFLNK = 0xa000,
            O_CREAT = 0x0100,
            O_EXCL = 0x0400,
            UV_FS_O_FILEMAP = 0x2000_0000,
            UV_FS_O_TEMPORARY = 0x0040,
            UV_FS_O_SHORT_LIVED = 0x1000,
            UV_FS_O_SEQUENTIAL = 0x0020,
            UV_FS_O_RANDOM = 0x0010,
            O_TRUNC = 0x0200,
            O_APPEND = 0x0008,
            F_OK = 0,
            R_OK = 4,
            W_OK = 2,
            X_OK = 1,
        );
    }

    numbers!(
        UV_FS_COPYFILE_EXCL = 1,
        COPYFILE_EXCL = 1,
        UV_FS_COPYFILE_FICLONE = 2,
        COPYFILE_FICLONE = 2,
        UV_FS_COPYFILE_FICLONE_FORCE = 4,
        COPYFILE_FICLONE_FORCE = 4,
    );

    Ok(constants)
}

fn dirent_types(constants: &Object<'_>) -> Result<()> {
    let names = [
        "UV_DIRENT_UNKNOWN",
        "UV_DIRENT_FILE",
        "UV_DIRENT_DIR",
        "UV_DIRENT_LINK",
        "UV_DIRENT_FIFO",
        "UV_DIRENT_SOCKET",
        "UV_DIRENT_CHAR",
        "UV_DIRENT_BLOCK",
    ];

    for (value, name) in (0_i32..).zip(names) {
        constants.set(name, value)?;
    }

    Ok(())
}
