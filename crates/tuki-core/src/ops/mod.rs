use fs::{read_file_async, read_file_sync, write_file_async, write_file_sync};
use microtasks::enqueue_microtask;
use timers::{cancel_timer, schedule_immediate, schedule_timer};
use tuki_macros::{generate_ops_module, op};

mod fs;
mod microtasks;
mod timers;

#[op]
fn print(value: String, error: bool) {
    if error {
        eprintln!("{}", value);
    } else {
        println!("{}", value);
    }
}

generate_ops_module!(
    ops = [
        print,
        read_file_sync,
        write_file_sync,
        read_file_async,
        write_file_async,
        schedule_timer,
        schedule_immediate,
        cancel_timer,
        enqueue_microtask
    ],
    name = CoreOps,
);
