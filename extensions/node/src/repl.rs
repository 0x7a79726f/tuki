use tuki_core::{
    module_loader::source::canonical_source_identity,
    op, repl,
    values::{Ctx, Error, Result, Value},
};

#[op]
pub fn repl_prepare<'js>(
    ctx: Ctx<'js>,
    source: String,
    import_helper: String,
) -> Result<Vec<Value<'js>>> {
    let prepared = repl::prepare(&source, &import_helper)?;

    Ok(vec![
        ctx.string(&prepared.source),
        ctx.boolean(prepared.asynchronous),
        ctx.boolean(prepared.incomplete),
    ])
}

#[op]
pub fn repl_import<'js>(
    ctx: Ctx<'js>,
    base: String,
    specifier: String,
    keys: Vec<String>,
    kind: Option<String>,
) -> Result<Vec<Value<'js>>> {
    let vfs = tuki_core::vfs::current(ctx)?;
    let base = canonical_source_identity(vfs.as_deref(), &base)
        .map_err(|error| Error::type_error(error.to_string()))?;

    repl::import(ctx, &base, &specifier, &keys, kind.as_deref())
}
