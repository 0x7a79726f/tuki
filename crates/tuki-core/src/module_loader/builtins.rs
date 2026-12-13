use crate::ops::CoreOps;
use tuki_macros::builtin_modules;

builtin_modules! {
    tuki {
        Private "core/ops" => native(CoreOps),
        Private "core/async_context" => ts("core/async_context.ts"),
        Private "core/primordials" => ts("core/primordials.ts"),
        Private "core/bootstrap" => ts("core/bootstrap.ts"),
        Private "core/microtasks" => ts("core/microtasks.ts"),
        Private "core/commonjs" => ts("core/commonjs.ts"),
        Private "core/stack" => ts("core/stack.ts"),
        Private "core/dom-exception" => ts("core/dom_exception.ts"),
    }
}
