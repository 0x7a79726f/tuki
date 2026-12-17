use tuki_macros::op;

use crate::values::{Function, Result};

/// Private to `tuki:core/primordials`, which builds its uncurried methods with it.
#[op]
pub fn uncurry_this<'js>(target: Function<'js>) -> Result<Function<'js>> {
    target.uncurry_this()
}
