//! `node:crypto`, installed separately so the `node` extension does not depend on
//! `crypto` and Web Crypto stays usable without Node compatibility.

use tuki_core::extension;

extension! {
    name = "node-crypto",
    dependencies = ["crypto", "encoding", "node"],
    modules = {
        node {
            "crypto" => ts("crypto.ts"),
        }
    },
}
