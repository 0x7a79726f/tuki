use tuki_core::{
    op, realms,
    values::{Ctx, Result, Value},
};

#[op]
pub fn vm_create_context<'js>(ctx: Ctx<'js>) -> Result<Vec<Value<'js>>> {
    realms::create(ctx)
}

#[op]
pub fn vm_validate_script(
    ctx: Ctx<'_>,
    source: String,
    filename: String,
    line: u32,
    column: u32,
) -> Result<()> {
    realms::validate(ctx, &source, &filename, line, column)
}

#[op]
pub fn vm_run_script<'js>(
    ctx: Ctx<'js>,
    handle: Value<'js>,
    source: String,
    filename: String,
    line: u32,
    column: u32,
) -> Result<Value<'js>> {
    realms::run(ctx, handle, &source, &filename, line, column)
}

#[op]
pub fn vm_compile_function<'js>(
    ctx: Ctx<'js>,
    handle: Value<'js>,
    source: String,
    params: Vec<String>,
    filename: String,
    line: u32,
    column: u32,
) -> Result<Value<'js>> {
    realms::compile_function(ctx, handle, params, source, &filename, line, column)
}
