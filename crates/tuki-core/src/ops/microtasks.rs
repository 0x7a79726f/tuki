use rquickjs::{Function, Result};
use tuki_macros::op;

#[op]
pub fn enqueue_microtask(callback: Function<'_>) -> Result<()> {
    callback.defer(())
}
