//! Node HTTP adapters over TCP/TLS and the shared native HTTP extension.
use tuki_core::extension;

extension! {
    name = "node-http",
    dependencies = ["node", "node-stream", "node-net", "node-tls", "http", "streams", "tls", "node-url"],
    modules = {
        tuki {
            Private "node-http/core" => ts("http/core.ts"),
            Private "node-http/wire" => ts("http/wire.ts"),
        }
        node {
            "http" => ts("http/mod.ts"),
            "https" => ts("http/https.ts"),
            "http2" => ts("http/http2.ts"),
            "_http_agent" => ts("legacy/http_agent.ts"),
            "_http_client" => ts("legacy/http_client.ts"),
            "_http_common" => ts("legacy/http_common.ts"),
            "_http_incoming" => ts("legacy/http_incoming.ts"),
            "_http_outgoing" => ts("legacy/http_outgoing.ts"),
            "_http_server" => ts("legacy/http_server.ts"),
        }
    },
}
