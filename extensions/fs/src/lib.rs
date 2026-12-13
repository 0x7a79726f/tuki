mod constants;
mod ops;
mod path_ops;

use constants::fs_constants;
use ops::{read_file_async, read_file_sync, write_file_async, write_file_sync};
use path_ops::{internal_module_stat, path_async, path_sync};
use tuki_core::extension;

extension! {
    name = "fs",
    dependencies = ["node", "encoding", "node-url"],
    ops = [
        read_file_async, read_file_sync, write_file_async, write_file_sync,
        path_sync, path_async, fs_constants, internal_module_stat,
    ],
    modules = {
        tuki {
            Private "fs/glob" => ts("glob.ts"),
            Private "fs/helpers" => ts("helpers.ts"),
            Private "fs/path_api" => ts("path_api.ts"),
        }
        node {
            "fs" => ts("fs.ts"),
            "fs/promises" => ts("fs_promises.ts"),
        }
    },
}
