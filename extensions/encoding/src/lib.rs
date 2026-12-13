pub mod encoding;
mod ops;

use ops::{
    create_text_decoder, node_decode, node_encode, text_decode, text_decoder_encoding,
    utf8_byte_length, validate_bytes,
};

use tuki_core::extension;

extension! {
    name = "encoding",
    dependencies = ["webidl"],
    grants = ["node-stream", "fs", "node", "node-crypto", "encoding-streams", "blob", "fetch", "tcp", "udp", "node-ffi", "node-sqlite", "tls", "node-http", "node-zlib", "wasm"],
    ops = [node_encode, node_decode, create_text_decoder, text_decode,
        text_decoder_encoding, utf8_byte_length, validate_bytes],
    modules = {
        tuki {
            Private "encoding/mod" => ts("encoding.ts"),
            Private "encoding/bytes" => ts("bytes.ts"),
            Private "encoding/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:encoding/bootstrap"],
}
