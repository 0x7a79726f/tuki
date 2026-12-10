mod ops;
use ops::{read_file_async, read_file_sync, write_file_async, write_file_sync};
use tuki_core::extension;

extension! {
    name = "fs",
    dependencies = ["node", "encoding"],
    ops = [read_file_async, read_file_sync, write_file_async, write_file_sync],
    modules = {
        tuki { Private "fs/helpers" => ts("helpers.ts") }
        node {
            "fs" => ts("fs.ts"),
            "fs/promises" => ts("fs_promises.ts"),
        }
    },
}
