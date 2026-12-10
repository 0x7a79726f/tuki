use crate::{
    module_loader::registry::{Access, BuiltinModule},
    ops::CoreOps,
};
use rquickjs::Module;
use tuki_macros::builtin_modules;

pub fn get_builtin(name: &str) -> Option<&'static BuiltinModule> {
    BUILTIN_MODULES.iter().find(|m| m.name == name)
}

pub fn resolve_builtin(name: &str) -> Option<&'static BuiltinModule> {
    get_builtin(name).or_else(|| BUILTIN_MODULES.iter().find(|m| m.alias == Some(name)))
}

pub fn is_builtin(name: &str) -> bool {
    get_builtin(name).is_some()
}

builtin_modules! {
    tuki {
        Private "core/ops" => native(CoreOps),
        Private "core/primordials"    => js("../js/core/primordials.js"),
        Private "core/bootstrap"      => js("../js/core/bootstrap.js"),
        Private "core/timers"        => js("../js/core/timers.js"),
        Private "core/microtasks"    => js("../js/core/microtasks.js"),
        Private "core/buffer" => js("../js/core/buffer.js"),
        Private "core/fs" => js("../js/core/fs.js"),
        Private "core/bytes" => js("../js/core/bytes.js"),
        Private "core/encoding" => js("../js/core/encoding.js"),
    }
    node {
        "buffer" => js("../js/modules/buffer.js"),
        "console" => js("../js/modules/console.js"),
        "fs" => js("../js/modules/fs.js"),
        "fs/promises" => js("../js/modules/fs_promises.js"),
        "timers" => js("../js/modules/timers.js"),
        "timers/promises" => js("../js/modules/timers_promises.js"),
        "util" => js("../js/modules/util.js"),
    }
}
