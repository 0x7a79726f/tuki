mod constants;
mod fd;
use fd::{fd_async, fd_close, fd_close_async, fd_open, fd_open_async, fd_sync};
mod ops;
mod path_ops;

use constants::fs_constants;
use ops::{read_file_async, read_file_sync, write_file_async, write_file_sync};
use path_ops::{internal_module_stat, path_async, path_sync, path_times_async, path_times_sync};
use tuki_core::extension;

extension! {
    name = "fs",
    state = fd::initialize,
    dependencies = ["node", "encoding", "node-url", "node-stream"],
    ops = [
        read_file_async, read_file_sync, write_file_async, write_file_sync,
        fd_open, fd_open_async, fd_close, fd_close_async, fd_sync, fd_async,
        path_sync, path_async, path_times_sync, path_times_async, fs_constants,
        internal_module_stat,
    ],
    modules = {
        tuki {
            Private "fs/glob" => ts("glob.ts"),
            Private "fs/cp" => ts("cp.ts"),
            Private "fs/file_streams" => ts("fd/streams.ts"),
            Private "fs/file_handle" => ts("fd/file_handle.ts"),
            Private "fs/fd_api" => ts("fd/api.ts"),
            Private "fs/helpers" => ts("helpers.ts"),
            Private "fs/path_api" => ts("path_api.ts"),
        }
        node {
            "fs" => ts("fs.ts"),
            "fs/promises" => ts("fs_promises.ts"),
        }
    },
}
