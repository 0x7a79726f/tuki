//! Same-VM realms for script evaluation. Engine cells stay behind this module.
//! Secondary realms share the host's job queue and never bootstrap extensions.
use crate::{
    module_loader::evaluation,
    runtime::host::HostState,
    values::{Ctx, Error, Object, Result, Value, utf16},
};
use libjs_sys::libjs_rust::api::{
    self, ForeignCellSlot, Gc, NativeFunction, Realm, Script, Trace, Visitor,
};

pub(crate) const SCRIPT_PREFIX: &str = "tuki:vm-script:";

// A traced handle, rather than a Persistent root in an opaque native object,
// allows a realm and its global to be collected together even if they cycle.
struct RealmCapture(Gc<Realm>);

// SAFETY: the capture is immutable and traces its only GC cell.
unsafe impl Trace for RealmCapture {
    fn trace<'c>(&'c self, visitor: &mut Visitor<'c>) {
        self.0.trace(visitor);
    }
}

fn target(ctx: Ctx<'_>, handle: Value<'_>) -> Result<Gc<Realm>> {
    ctx.ensure_same_vm(handle.ctx())?;
    if handle.is_undefined() {
        return HostState::get(ctx.vm())?
            .main_realm
            .get()
            .ok_or_else(|| Error::message("Main realm is unavailable"));
    }
    let object = handle
        .as_object()
        .ok_or_else(|| Error::type_error("Invalid VM context"))?;
    NativeFunction::captures_if::<RealmCapture>(&object.raw())
        .map(|capture| capture.0)
        .ok_or_else(|| Error::type_error("Invalid VM context"))
}

/// Returns [opaque realm handle, actual realm global]. The temporary initial
/// context is popped immediately; Script evaluation supplies its own context.
pub fn create<'js>(ctx: Ctx<'js>) -> Result<Vec<Value<'js>>> {
    let vm = ctx.vm();
    let context = Realm::initialize_host_defined_realm(vm, None, None)
        .map_err(|error| Error::from_throw(ctx, error))?;
    let realm = context.realm().expect("initialized realm has a realm");
    let global = Object::from_raw(ctx, realm.global_object()).as_value();
    // Root the realm before popping the initial context.
    let root = api::CellRoot::new(realm);
    vm.pop_execution_context();
    drop(context);
    let handle = NativeFunction::create_anonymous(
        vm,
        RealmCapture(realm),
        |vm, _: &RealmCapture| {
            vm.throw_completion_with_message(
                api::ErrorKind::TypeError,
                "VM context handles cannot be called".into(),
            )
        },
        0,
    );
    let handle = Value::from_raw(ctx, api::Value::from_object(handle));
    drop(root);
    Ok(vec![handle, global])
}

fn parse(
    ctx: Ctx<'_>,
    realm: Gc<Realm>,
    source: &str,
    filename: &str,
    line: u32,
    column: u32,
) -> Result<Gc<Script>> {
    let source = if column == 0 {
        source.to_owned()
    } else {
        format!("{}{}", " ".repeat(column as usize), source)
    };
    let identity = format!("{SCRIPT_PREFIX}{filename}");
    Script::parse_with_host_defined(
        ctx.vm(),
        &utf16(&source),
        realm,
        &identity,
        utf16(filename),
        ForeignCellSlot::empty(),
        line as usize + 1,
    )
    .map_err(|errors| evaluation::parse_error(filename, &errors))
}

pub fn validate(ctx: Ctx<'_>, source: &str, filename: &str, line: u32, column: u32) -> Result<()> {
    let realm = target(ctx, ctx.undefined())?;
    parse(ctx, realm, source, filename, line, column)?;
    Ok(())
}

pub fn run<'js>(
    ctx: Ctx<'js>,
    handle: Value<'js>,
    source: &str,
    filename: &str,
    line: u32,
    column: u32,
) -> Result<Value<'js>> {
    let realm = target(ctx, handle.clone())?;
    let script = parse(ctx, realm, source, filename, line, column)?;
    let _root = api::CellRoot::new(script);
    let result = ctx
        .vm()
        .run_script(script, None)
        .map_err(|error| Error::from_throw(ctx, error))?;
    Ok(Value::from_raw(ctx, result))
}

/// Use the target realm's intrinsic Function constructor to independently
/// validate the parameter list and body. No user-modifiable global is consulted.
pub fn compile_function<'js>(
    ctx: Ctx<'js>,
    handle: Value<'js>,
    params: Vec<String>,
    body: String,
    filename: &str,
    line: u32,
    column: u32,
) -> Result<Value<'js>> {
    let realm = target(ctx, handle.clone())?;
    let constructor = realm.intrinsics().function_constructor(ctx.vm());
    let constructor = Value::from_raw(ctx, api::Value::from_object(constructor))
        .as_function()
        .ok_or_else(|| Error::message("Function intrinsic unavailable"))?;
    let mut args = params
        .iter()
        .map(|param| ctx.string(param))
        .collect::<Vec<_>>();
    args.push(ctx.string(&body));
    // The constructor parses parameters and body separately, preventing a
    // malformed parameter from escaping the function expression below.
    constructor.call(ctx.undefined(), &args)?;
    let source = format!("(function ({}\n) {{\n{}\n}})", params.join(","), body);
    run(ctx, handle, &source, filename, line, column)
}
