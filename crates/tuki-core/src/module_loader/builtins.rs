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
        Private "core/primordials"    => ts("core/primordials.ts"),
        Private "core/bootstrap"      => ts("core/bootstrap.ts"),
        Private "core/timers"        => ts("core/timers.ts"),
        Private "core/microtasks"    => ts("core/microtasks.ts"),
        Private "core/buffer" => ts("core/buffer.ts"),
        Private "core/fs" => ts("core/fs.ts"),
        Private "core/bytes" => ts("core/bytes.ts"),
        Private "core/encoding" => ts("core/encoding.ts"),
    }
    node {
        "buffer" => ts("modules/buffer.ts"),
        "console" => ts("modules/console.ts"),
        "fs" => ts("modules/fs.ts"),
        "fs/promises" => ts("modules/fs_promises.ts"),
        "timers" => ts("modules/timers.ts"),
        "timers/promises" => ts("modules/timers_promises.ts"),
        "util" => ts("modules/util.ts"),
    }
}
