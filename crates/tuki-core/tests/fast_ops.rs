use std::cell::Cell;

use tuki_core::{
    Tuki,
    extension::Extension,
    op,
    values::{Ctx, Result},
};

macro_rules! identity_ops {
    ($($name:ident, $regular:ident: $type:ty);* $(;)?) => {
        $(
            #[op(fast)]
            fn $name(value: $type) -> $type {
                value
            }

            #[op]
            fn $regular(value: $type) -> $type {
                value
            }
        )*

        fn initialize(ctx: Ctx<'_>) -> Result<()> {
            CALLS.with(|calls| calls.set(0));
            let global = ctx.global()?;
            $(
                global.set($name::NAME, $name::create(ctx)?)?;
                global.set($regular::NAME, $regular::create(ctx)?)?;
            )*
            global.set("mixed", mixed::create(ctx)?)?;
            global.set("nothing", nothing::create(ctx)?)?;
            global.set("counted", counted::create(ctx)?)?;
            global.set("countedVoid", counted_void::create(ctx)?)?;
            global.set("takeCallCount", take_call_count::create(ctx)?)?;
            Ok(())
        }
    };
}

identity_ops! {
    number, regular_number: f64;
    signed, regular_signed: i32;
    unsigned, regular_unsigned: u32;
    wide_signed, regular_wide_signed: i64;
    wide_unsigned, regular_wide_unsigned: u64;
    size, regular_size: usize;
    boolean, regular_boolean: bool;
}

#[op(fast)]
fn mixed(float_input: f64, integer: i32, flag: bool, wide: i64) -> f64 {
    float_input + f64::from(integer) + if flag { wide as f64 } else { 0.0 }
}

#[op(fast)]
fn nothing() {}

thread_local! {
    static CALLS: Cell<u32> = const { Cell::new(0) };
}

#[op(fast)]
fn counted(value: i32, flag: bool) -> i32 {
    CALLS.with(|calls| calls.set(calls.get().wrapping_add(1)));
    if flag { value } else { value.wrapping_neg() }
}

#[op(fast)]
fn counted_void() {
    CALLS.with(|calls| calls.set(calls.get().wrapping_add(1)));
}

#[op]
fn take_call_count() -> u32 {
    CALLS.with(|calls| calls.replace(0))
}

#[tokio::test(flavor = "current_thread")]
async fn fast_ops_match_ordinary_conversion_and_call_semantics() {
    let source = include_str!("fixtures/fast_ops.js");
    // Independent VMs must own their native metadata and function identities.
    for _ in 0..2 {
        let mut runtime = Tuki::builder()
            .extension(Extension {
                initialize: Some(initialize),
                ..Extension::new("fast-op-test")
            })
            .build()
            .unwrap();
        runtime.execute_main(source, None).await.unwrap();
        runtime.run_gc();
        runtime
            .execute_main(
                "if (number(42) !== 42 || mixed(0.5, -3, true, -7) !== -9.5) throw Error('Collected fast op');",
                Some("fast-op-after-gc.js"),
            )
            .await
            .unwrap();
    }
}
