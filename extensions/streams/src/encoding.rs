//! `TextEncoderStream` and `TextDecoderStream` from the Encoding Standard.
//!
//! They are a separate extension, `encoding-streams`, so that neither the `encoding` nor the
//! `streams` extension depends on the other. The standard runtime installs it when both are
//! enabled.

use tuki_core::extension;

extension! {
    name = "encoding-streams",
    dependencies = ["webidl", "encoding", "streams"],
    grants = ["node-stream"],
    modules = {
        tuki {
            Private "encoding-streams/bootstrap" => ts("text_streams.ts"),
        }
    },
    bootstrap = ["tuki:encoding-streams/bootstrap"],
}
