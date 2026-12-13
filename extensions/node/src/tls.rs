//! Node TLS adapter; shared TLS contexts and the TCP extension own native I/O.
use tuki_core::extension;
extension! {
    name = "node-tls",
    dependencies = ["node", "node-net", "tcp", "tls"],
    modules = { node { "tls" => ts("tls/mod.ts"), } },
}
