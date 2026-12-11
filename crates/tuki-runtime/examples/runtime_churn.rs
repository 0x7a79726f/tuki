//! Repeatedly create, use, and drop standard runtimes on one thread.
//!
//! Prints one JSON object with per-runtime timings and the process's peak resident set
//! size. Used by `examples/bench/engine_comparison.py`; run a release build directly.

use std::time::Instant;

const SCRIPT: &str = "globalThis.result = [1, 2, 3].map((value) => value * 2).join(',');";

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(f64::total_cmp);

    values[values.len() / 2]
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let count: usize = std::env::args()
        .nth(1)
        .and_then(|value| value.parse().ok())
        .unwrap_or(200);
    let mut build = Vec::with_capacity(count);
    let mut execute = Vec::with_capacity(count);
    let mut drop_times = Vec::with_capacity(count);
    let started = Instant::now();

    for _ in 0..count {
        let start = Instant::now();
        let mut runtime = match tuki_runtime::builder().build() {
            Ok(runtime) => runtime,
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        };

        build.push(start.elapsed().as_secs_f64() * 1000.0);

        let start = Instant::now();

        if let Err(error) = runtime.execute_main(SCRIPT, None).await {
            eprintln!("{error}");
            std::process::exit(1);
        }

        execute.push(start.elapsed().as_secs_f64() * 1000.0);

        let start = Instant::now();

        drop(runtime);
        drop_times.push(start.elapsed().as_secs_f64() * 1000.0);
    }

    let total = started.elapsed().as_secs_f64() * 1000.0;

    println!(
        "{{\"runtimes\":{count},\"total_ms\":{total},\"build_median_ms\":{},\
         \"execute_median_ms\":{},\"drop_median_ms\":{}}}",
        median(&mut build),
        median(&mut execute),
        median(&mut drop_times),
    );
}
