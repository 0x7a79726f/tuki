//! The WHATWG Streams Standard: readable, writable, and transform streams, their readers,
//! writers, controllers, and queuing strategies.
//!
//! The interfaces and algorithms are written in TypeScript. A native operation clones
//! chunks for `tee()`. Trusted extensions create streams through `tuki:streams/private`.

use tuki_core::{
    extension, op,
    structured_data::{deserialize_with_transfer, serialize_with_transfer},
    values::{Ctx, Result, Value, Values},
};

/// StructuredClone(chunk), used when a teed stream clones the chunks of its second branch.
#[op]
pub fn clone_chunk<'js>(ctx: Ctx<'js>, chunk: Value<'js>) -> Result<Value<'js>> {
    let serialized = serialize_with_transfer(&chunk, &Values::new(ctx))?;

    deserialize_with_transfer(serialized)
}

extension! {
    name = "streams",
    dependencies = ["webidl", "events"],
    ops = [clone_chunk],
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
