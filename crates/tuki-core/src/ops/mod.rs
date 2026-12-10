use fs::{read_file_sync, write_file_sync};
use rquickjs::Coerced;
use timers::{cancel_timer, schedule_timer};
use tuki_macros::{generate_ops_module, op};

mod fs;
mod timers;

#[op]
fn print(value: Coerced<String>, error: bool) {
    if error {
        eprintln!("{}", value.0);
    } else {
        println!("{}", value.0);
    }
}

generate_ops_module!(
    ops = [
        print,
        read_file_sync,
        write_file_sync,
        schedule_timer,
        cancel_timer
    ],
    name = CoreOps,
);
