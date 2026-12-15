mod ops;
use ops::{
    cancel_timer, refresh_timer, schedule_immediate, schedule_timer, set_timer_referenced,
    set_timer_start, timer_has_ref, timer_start,
};
use tuki_core::extension;

extension! {
    name = "timers",
    grants = ["tcp"],
    ops = [
        schedule_timer,
        refresh_timer,
        schedule_immediate,
        cancel_timer,
        set_timer_referenced,
        timer_has_ref,
        timer_start,
        set_timer_start,
    ],
    modules = {
        tuki {
            Private "timers/mod" => ts("timers.ts"),
            Private "timers/bootstrap" => ts("bootstrap.ts"),
        }
        node {
            "timers" => ts("timers_module.ts"),
            "timers/promises" => ts("timers_promises.ts"),
        }
    },
    bootstrap = ["tuki:timers/bootstrap"],
}
