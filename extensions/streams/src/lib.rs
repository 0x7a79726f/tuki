//! The WHATWG Streams Standard: readable, writable, and transform streams, their readers,
//! writers, controllers, and queuing strategies.
//!
//! The interfaces and algorithms are written in TypeScript. Native operations clone chunks
//! for `tee()` and connect streams to the native byte sources and sinks of [`native`], which
//! other extensions create through `tuki:streams/private`.

pub mod encoding;
pub mod native;

use native::{
    native_pipe, native_pipe_control, native_pipe_stop, native_sink_abort, native_sink_close,
    native_sink_write, native_source_cancel, native_source_read, native_source_read_into,
};
use tuki_core::{
    extension, op,
    structured_data::{deserialize_with_transfer, serialize_with_transfer},
    values::{Ctx, Object, Result, Value, Values},
};

#[op]
pub fn stream_mark_uncloneable(object: Object<'_>) -> Result<()> {
    tuki_core::structured_data::mark_uncloneable(object)
}

/// StructuredClone(chunk), used when a teed stream clones the chunks of its second branch.
#[op]
pub fn clone_chunk<'js>(ctx: Ctx<'js>, chunk: Value<'js>) -> Result<Value<'js>> {
    let serialized = serialize_with_transfer(&chunk, &Values::new(ctx))?;

    deserialize_with_transfer(serialized)
}

extension! {
    name = "streams",
    dependencies = ["webidl", "events"],
    grants = ["encoding-streams", "blob", "fetch", "node-stream", "http", "node-http"],
    ops = [
        stream_mark_uncloneable,
        clone_chunk,
        native_source_read,
        native_source_read_into,
        native_source_cancel,
        native_sink_write,
        native_sink_close,
        native_sink_abort,
        native_pipe_control,
        native_pipe_stop,
        native_pipe,
    ],
    modules = {
        tuki {
            Private "streams/interfaces" => ts("interfaces.ts"),
            Private "streams/algorithms" => ts("algorithms.ts"),
            Private "streams/private" => ts("private.ts"),
            Private "streams/bootstrap" => ts("bootstrap.ts"),
        }
    },
    bootstrap = ["tuki:streams/bootstrap"],
}
