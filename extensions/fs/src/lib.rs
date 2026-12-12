mod ops;
mod path_ops;
use path_ops::{append_async, append_sync, path_async, path_sync};
use ops::{read_file_async, read_file_sync, write_file_async, write_file_sync};
use tuki_core::extension;

extension! {
    name = "fs",
    dependencies = ["node", "encoding"],
    ops = [
        read_file_async, read_file_sync, write_file_async, write_file_sync,
        path_sync, path_async, append_sync, append_async,
    ],
    modules = {
        tuki {
            Private "fs/helpers" => ts("helpers.ts"),
            Private "fs/path_api" => ts("path_api.ts"),
        }
        node {
            "fs" => ts("fs.ts"),
            "fs/promises" => ts("fs_promises.ts"),
        }
    },
}
