//! Bounded native-call diagnostics. Build in release, then invoke the binary directly.
use std::{
    alloc::{GlobalAlloc, Layout, System},
    cell::Cell,
    error::Error,
    time::Instant,
};

use tuki_core::{
    Tuki,
    bytes::Bytes,
    extension::Extension,
    op, state,
    values::{Ctx, Result},
};

#[derive(Clone, Copy, Default)]
struct Sample {
    counting: bool,
    allocations: u64,
    bytes: u64,
    started: Option<Instant>,
    nanoseconds: u128,
}

thread_local! {
    // A const-initialized Cell needs neither allocation nor a TLS destructor.
    static SAMPLE: Cell<Sample> = const { Cell::new(Sample {
        counting: false,
        allocations: 0,
        bytes: 0,
        started: None,
        nanoseconds: 0,
    }) };
}

struct CountingAllocator;

fn record_allocation(bytes: usize) {
    SAMPLE.with(|sample| {
        let mut current = sample.get();
        if current.counting {
            current.allocations += 1;
            current.bytes += bytes as u64;
            sample.set(current);
        }
    });
}

// SAFETY: Every allocation and deallocation is forwarded unchanged to System.
// Accounting uses only a const-initialized Cell and does not allocate or call JS.
unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc(layout) };
        if !pointer.is_null() {
            record_allocation(layout.size());
        }
        pointer
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc_zeroed(layout) };
        if !pointer.is_null() {
            record_allocation(layout.size());
        }
        pointer
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let pointer = unsafe { System.realloc(pointer, layout, new_size) };
        if !pointer.is_null() {
            record_allocation(new_size);
        }
        pointer
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) };
    }
}

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

#[op]
fn add_number(left: f64, right: f64) -> f64 {
    left + right
}

#[op]
fn add_integer(value: i32) -> i32 {
    value.wrapping_add(1)
}

#[op]
fn negate_boolean(value: bool) -> bool {
    !value
}

#[op]
fn return_void() {}

#[op(fast)]
fn fast_add_number(left: f64, right: f64) -> f64 {
    left + right
}

#[op(fast)]
fn fast_add_integer(value: i32) -> i32 {
    value.wrapping_add(1)
}

#[op(fast)]
fn fast_negate_boolean(value: bool) -> bool {
    !value
}

#[op(fast)]
fn fast_return_void() {}

fn clock_reading() -> f64 {
    static ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

#[op]
fn clock_now() -> f64 {
    clock_reading()
}

#[op(fast)]
fn fast_clock_now() -> f64 {
    clock_reading()
}

#[op]
fn string_length(value: String) -> u32 {
    value.len() as u32
}

#[op]
fn buffer_length(value: Bytes) -> u32 {
    value.0.len() as u32
}

#[op]
fn read_state(ctx: Ctx<'_>) -> Result<u32> {
    state::with_state(ctx, |state| Ok(*state.get::<u32>()?))
}

#[op]
fn begin_sample() {
    SAMPLE.with(|sample| {
        sample.set(Sample {
            counting: true,
            started: Some(Instant::now()),
            ..Sample::default()
        })
    });
}

#[op]
fn end_sample() {
    SAMPLE.with(|sample| {
        let mut current = sample.get();
        current.counting = false;
        current.nanoseconds = current
            .started
            .map_or(0, |started| started.elapsed().as_nanos());
        sample.set(current);
    });
}

fn initialize(ctx: Ctx<'_>) -> Result<()> {
    let global = ctx.global()?;
    global.set("addNumber", add_number::create(ctx)?)?;
    global.set("addInteger", add_integer::create(ctx)?)?;
    global.set("negateBoolean", negate_boolean::create(ctx)?)?;
    global.set("returnVoid", return_void::create(ctx)?)?;
    global.set("fastAddNumber", fast_add_number::create(ctx)?)?;
    global.set("fastAddInteger", fast_add_integer::create(ctx)?)?;
    global.set("fastNegateBoolean", fast_negate_boolean::create(ctx)?)?;
    global.set("fastReturnVoid", fast_return_void::create(ctx)?)?;
    global.set("clockNow", clock_now::create(ctx)?)?;
    global.set("fastClockNow", fast_clock_now::create(ctx)?)?;
    global.set("stringLength", string_length::create(ctx)?)?;
    global.set("bufferLength", buffer_length::create(ctx)?)?;
    global.set("readState", read_state::create(ctx)?)?;
    global.set("beginSample", begin_sample::create(ctx)?)?;
    global.set("endSample", end_sample::create(ctx)?)?;
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> std::result::Result<(), Box<dyn Error>> {
    let iterations = std::env::args()
        .nth(1)
        .map_or(Ok(1_000_000), |value| value.parse::<u32>())?;
    let rounds = std::env::args()
        .nth(2)
        .map_or(Ok(5), |value| value.parse::<u32>())?;
    if iterations == 0 || rounds == 0 {
        return Err("Iterations and rounds must be positive".into());
    }
    let cases = [
        ("javascript", "value = value + 1", "count", ""),
        ("number", "value = addNumber(value, 1)", "count", ""),
        (
            "fast-number",
            "value = fastAddNumber(value, 1)",
            "count",
            "",
        ),
        ("fast-integer", "value = fastAddInteger(value)", "count", ""),
        (
            "fast-boolean",
            "value = fastNegateBoolean(value)",
            "!!(count % 2)",
            "",
        ),
        ("fast-void", "fastReturnVoid(); value++", "count", ""),
        ("integer", "value = addInteger(value)", "count", ""),
        (
            "boolean",
            "value = negateBoolean(value)",
            "!!(count % 2)",
            "",
        ),
        ("void", "returnVoid(); value++", "count", ""),
        (
            "string",
            "value += stringLength(input)",
            "count * 16",
            "const input = '0123456789abcdef';",
        ),
        (
            "buffer",
            "value += bufferLength(input)",
            "count * 16",
            "const input = new Uint8Array(16);",
        ),
        ("clock", "value += clockNow() >= 0 ? 1 : 0", "count", ""),
        (
            "fast-clock",
            "value += fastClockNow() >= 0 ? 1 : 0",
            "count",
            "",
        ),
        (
            "integer-fallback",
            "value = addInteger(value + 0.25)",
            "count",
            "",
        ),
        (
            "fast-integer-fallback",
            "value = fastAddInteger(value + 0.25)",
            "count",
            "",
        ),
        ("state", "value += readState()", "count", ""),
    ];
    for (name, operation, expected, setup) in cases {
        for round in 0..rounds {
            let mut runtime = Tuki::builder()
                .state(1_u32)
                .extension(Extension {
                    initialize: Some(initialize),
                    ..Extension::new("native-call-bench")
                })
                .build()?;
            let initial = if name.ends_with("boolean") {
                "false"
            } else {
                "0"
            };
            let source = format!(
                r#"
                {setup}
                function run(count) {{
                    let value = {initial};
                    for (let index = 0; index < count; index++) {{
                        {operation};
                    }}
                    if (value !== {expected}) throw new Error('Incorrect benchmark result');
                }}
                run(100000);
                beginSample();
                run({iterations});
                endSample();
            "#
            );
            runtime.execute_main(&source, None).await?;
            let sample = SAMPLE.with(Cell::get);
            println!(
                "{}",
                serde_json::json!({
                    "case": name,
                    "round": round,
                    "iterations": iterations,
                    "nanoseconds": sample.nanoseconds,
                    "rust_allocations_on_vm_thread": sample.allocations,
                    "rust_bytes_requested_on_vm_thread": sample.bytes,
                    "architecture": std::env::consts::ARCH,
                    "os": std::env::consts::OS,
                    "jit": std::env::var("LIBJS_JIT").unwrap_or_else(|_| "default".into()),
                })
            );
        }
    }
    Ok(())
}
