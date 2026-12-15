//! `node:crypto`, installed separately so the `node` extension does not depend on
//! `crypto` and Web Crypto stays usable without Node compatibility.

use tuki_core::extension;

extension! {
    name = "node-crypto",
    dependencies = ["crypto", "encoding", "node"],
    modules = {
        tuki {
            Private "node-crypto/util-bootstrap" => ts("util/crypto_bootstrap.ts"),
            Private "node-crypto/keys" => ts("crypto_keys.ts"),
            Private "node-crypto/asymmetric" => ts("crypto_asymmetric.ts"),
        }
        node {
            "crypto" => ts("crypto.ts"),
        }
    },
    bootstrap = ["tuki:node-crypto/util-bootstrap"],
}
