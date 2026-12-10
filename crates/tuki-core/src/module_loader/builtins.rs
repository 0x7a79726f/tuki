use crate::ops::CoreOps;
use tuki_macros::builtin_modules;

builtin_modules! {
    tuki {
        Private "core/ops" => native(CoreOps),
        Private "core/primordials" => ts("core/primordials.ts"),
        Private "core/bootstrap" => ts("core/bootstrap.ts"),
        Private "core/microtasks" => ts("core/microtasks.ts"),
        Private "core/commonjs" => ts("core/commonjs.ts"),
    }
}
