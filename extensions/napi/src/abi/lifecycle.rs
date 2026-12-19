//! Native environment ownership, finalizers and cleanup.

use super::*;
use tuki_core::{ops, state, values::WeakPersistent};

type Finalize = unsafe extern "C" fn(Handle, Handle, Handle);
type Cleanup = unsafe extern "C" fn(Handle);

#[derive(Clone, Copy)]
struct Finalizer {
    callback: Finalize,
    data: Handle,
    hint: Handle,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Wrap,
    External,
    Finalizer,
}

struct Attachment {
    target: WeakPersistent,
    kind: Kind,
    data: Handle,
    finalizer: Option<Finalizer>,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct TypeTag {
    lower: u64,
    upper: u64,
}

#[derive(Default)]
pub(super) struct Lifecycle {
    attachments: RefCell<Vec<Attachment>>,
    tags: RefCell<Vec<(WeakPersistent, TypeTag)>>,
    cleanup: RefCell<Vec<(Cleanup, Handle)>>,
    instance: Cell<Option<(Handle, Option<Finalizer>)>>,
}

#[derive(Default)]
struct RuntimeEnvironments(RefCell<Vec<Rc<Environment>>>);

pub(crate) fn initialize_lifecycle(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |s| {
        s.insert(RuntimeEnvironments::default())?;
        Ok(())
    })?;
    initialize_uv_loop(ctx)?;
    ops::register_native_addon_lifecycle(ctx, checkpoint, shutdown)
}

pub(super) fn register_environment(ctx: Ctx<'_>, env: Rc<Environment>) -> Result<()> {
    state::with_state(ctx, |s| {
        s.get::<RuntimeEnvironments>()?.0.borrow_mut().push(env);
        Ok(())
    })
}

fn environments(ctx: Ctx<'_>) -> Result<Vec<Rc<Environment>>> {
    state::with_state(ctx, |s| {
        Ok(s.get::<RuntimeEnvironments>()?.0.borrow().clone())
    })
}

fn matches<'js>(target: &WeakPersistent, ctx: Ctx<'js>, value: &Value<'js>) -> Result<bool> {
    Ok(target
        .value(ctx)?
        .is_some_and(|object| object.strict_equals(value)))
}

fn finalizer(callback: Option<Finalize>, data: Handle, hint: Handle) -> Option<Finalizer> {
    callback.map(|callback| Finalizer {
        callback,
        data,
        hint,
    })
}

fn run_finalizer(env: &Rc<Environment>, ctx: Ctx<'_>, f: Finalizer) -> Result<()> {
    enter(env, ctx, || {
        // SAFETY: this is the callback and data registered by the addon.
        unsafe {
            (f.callback)(env.handle(), f.data, f.hint);
        }
        Ok(())
    })
}

fn checkpoint(ctx: Ctx<'_>) -> Result<()> {
    for env in environments(ctx)? {
        if env.closing.get() {
            continue;
        }
        // Remove each record before calling user code, so reentrancy cannot
        // run a finalizer twice or invalidate a borrowed list.
        loop {
            let next = {
                let mut list = env.lifecycle.attachments.borrow_mut();
                let mut dead = None;
                for (i, item) in list.iter().enumerate() {
                    if item.target.value(ctx)?.is_none() {
                        dead = Some(i);
                        break;
                    }
                }
                dead.map(|i| list.remove(i))
            };
            let Some(item) = next else {
                break;
            };
            if let Some(f) = item.finalizer {
                run_finalizer(&env, ctx, f)?;
            }
        }
        env.lifecycle
            .tags
            .borrow_mut()
            .retain(|(target, _)| target.value(ctx).is_ok_and(|v| v.is_some()));
    }
    Ok(())
}

fn shutdown(ctx: Ctx<'_>) -> Result<()> {
    let mut first_error = None;
    let environments = environments(ctx)?;
    // Close every queue before waiting for any worker: a worker in one addon
    // may be blocked on a thread-safe function belonging to another addon.
    for env in &environments {
        env.closing.set(true);
        begin_threadsafe_shutdown(env);
    }
    for env in environments.iter().rev() {
        shutdown_async_work(env);
        if let Err(error) = finish_threadsafe_shutdown(env, ctx) {
            first_error.get_or_insert(error);
        }
        loop {
            let hook = env.lifecycle.cleanup.borrow_mut().pop();
            let Some((callback, data)) = hook else {
                break;
            };
            if let Err(error) = enter(env, ctx, || {
                unsafe {
                    callback(data);
                }
                Ok(())
            }) {
                first_error.get_or_insert(error);
            }
        }
        loop {
            let attachment = env.lifecycle.attachments.borrow_mut().pop();
            let Some(attachment) = attachment else {
                break;
            };
            if let Some(f) = attachment.finalizer
                && let Err(error) = run_finalizer(env, ctx, f)
            {
                first_error.get_or_insert(error);
            }
        }
        if let Some((_, Some(f))) = env.lifecycle.instance.take()
            && let Err(error) = run_finalizer(env, ctx, f)
        {
            first_error.get_or_insert(error);
        }
    }
    if let Err(error) = shutdown_uv_loop(ctx) {
        first_error.get_or_insert(error);
    }
    for env in environments {
        env.lifecycle.tags.borrow_mut().clear();
        env.references.borrow_mut().clear();
        env.deferred.borrow_mut().clear();
        env.contexts.borrow_mut().clear();
    }
    first_error.map_or(Ok(()), Err)
}

fn find_attachment<'js>(
    env: &Environment,
    ctx: Ctx<'js>,
    value: &Value<'js>,
    kind: Kind,
) -> Result<Option<usize>> {
    for (i, item) in env.lifecycle.attachments.borrow().iter().enumerate() {
        if item.kind == kind && matches(&item.target, ctx, value)? {
            return Ok(Some(i));
        }
    }
    Ok(None)
}

pub(super) fn is_external<'js>(ctx: Ctx<'js>, value: &Value<'js>) -> Result<bool> {
    for env in environments(ctx)? {
        if find_attachment(&env, ctx, value, Kind::External)?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

fn attach(
    env: &Environment,
    value: Value<'_>,
    kind: Kind,
    data: Handle,
    f: Option<Finalizer>,
    result: *mut Handle,
) -> std::result::Result<(), Status> {
    if env.closing.get() {
        return Err(16);
    }
    if !value.is_object() {
        return Err(OBJECT_EXPECTED);
    }
    let target = WeakPersistent::save(&value).ok_or(INVALID)?;
    if !result.is_null() {
        let reference = Reference::new(value, 0).ok_or(INVALID)?;
        let id = allocate_id().ok_or(FAILURE)?;
        env.references.borrow_mut().insert(id, reference);
        unsafe {
            output(result, ptr::without_provenance_mut(id.get()))?;
        }
    }
    env.lifecycle.attachments.borrow_mut().push(Attachment {
        target,
        kind,
        data,
        finalizer: f,
    });
    Ok(())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_wrap(
    env: Handle,
    object: Handle,
    data: Handle,
    cb: Option<Finalize>,
    hint: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?;
        if e.js(find_attachment(e, ctx, &object, Kind::Wrap))?
            .is_some()
        {
            return Err(INVALID);
        }
        if !result.is_null() && cb.is_none() {
            return Err(INVALID);
        }
        attach(
            e,
            object,
            Kind::Wrap,
            data,
            finalizer(cb, data, hint),
            result,
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_unwrap(env: Handle, object: Handle, result: *mut Handle) -> Status {
    active(env, false, |e, ctx| {
        let object = e.value(ctx, object)?;
        let i = e
            .js(find_attachment(e, ctx, &object, Kind::Wrap))?
            .ok_or(INVALID)?;
        unsafe { output(result, e.lifecycle.attachments.borrow()[i].data) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_remove_wrap(
    env: Handle,
    object: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let object = e.value(ctx, object)?;
        let i = e
            .js(find_attachment(e, ctx, &object, Kind::Wrap))?
            .ok_or(INVALID)?;
        let attachment = e.lifecycle.attachments.borrow_mut().remove(i);
        unsafe { output(result, attachment.data) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_add_finalizer(
    env: Handle,
    object: Handle,
    data: Handle,
    cb: Option<Finalize>,
    hint: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let cb = cb.ok_or(INVALID)?;
        attach(
            e,
            e.value(ctx, object)?,
            Kind::Finalizer,
            data,
            finalizer(Some(cb), data, hint),
            result,
        )
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_create_external(
    env: Handle,
    data: Handle,
    cb: Option<Finalize>,
    hint: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        if result.is_null() {
            return Err(INVALID);
        }
        let value = e.js(Object::new_null_prototype(ctx))?.as_value();
        attach(
            e,
            value.clone(),
            Kind::External,
            data,
            finalizer(cb, data, hint),
            ptr::null_mut(),
        )?;
        unsafe { output(result, e.save(value)?) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_value_external(
    env: Handle,
    value: Handle,
    result: *mut Handle,
) -> Status {
    active(env, false, |e, ctx| {
        let value = e.value(ctx, value)?;
        for owner in e.js(environments(ctx))? {
            if let Some(i) = e.js(find_attachment(&owner, ctx, &value, Kind::External))? {
                return unsafe { output(result, owner.lifecycle.attachments.borrow()[i].data) };
            }
        }
        Err(INVALID)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_type_tag_object(
    env: Handle,
    value: Handle,
    tag: *const TypeTag,
) -> Status {
    active(env, false, |e, ctx| {
        if tag.is_null() {
            return Err(INVALID);
        }
        let value = e.value(ctx, value)?;
        if !value.is_object() {
            return Err(OBJECT_EXPECTED);
        }
        for owner in e.js(environments(ctx))? {
            for (target, _) in owner.lifecycle.tags.borrow().iter() {
                if e.js(matches(target, ctx, &value))? {
                    return Err(INVALID);
                }
            }
        }
        let target = WeakPersistent::save(&value).ok_or(INVALID)?;
        e.lifecycle
            .tags
            .borrow_mut()
            .push((target, unsafe { tag.read() }));
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_check_object_type_tag(
    env: Handle,
    value: Handle,
    tag: *const TypeTag,
    result: *mut bool,
) -> Status {
    active(env, false, |e, ctx| {
        if tag.is_null() {
            return Err(INVALID);
        }
        let value = e.value(ctx, value)?;
        if !value.is_object() {
            return Err(OBJECT_EXPECTED);
        }
        let tag = unsafe { tag.read() };
        for owner in e.js(environments(ctx))? {
            for (target, found) in owner.lifecycle.tags.borrow().iter() {
                if e.js(matches(target, ctx, &value))? {
                    return unsafe { output(result, *found == tag) };
                }
            }
        }
        unsafe { output(result, false) }
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_add_env_cleanup_hook(
    env: Handle,
    hook: Option<Cleanup>,
    data: Handle,
) -> Status {
    active(env, true, |e, _ctx| {
        if e.closing.get() {
            return Err(16);
        }
        let hook = hook.ok_or(INVALID)?;
        let mut hooks = e.lifecycle.cleanup.borrow_mut();
        if hooks
            .iter()
            .any(|(f, d)| std::ptr::fn_addr_eq(*f, hook) && *d == data)
        {
            return Err(INVALID);
        }
        hooks.push((hook, data));
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_remove_env_cleanup_hook(
    env: Handle,
    hook: Option<Cleanup>,
    data: Handle,
) -> Status {
    active(env, true, |e, _ctx| {
        let hook = hook.ok_or(INVALID)?;
        let mut hooks = e.lifecycle.cleanup.borrow_mut();
        let i = hooks
            .iter()
            .rposition(|(f, d)| std::ptr::fn_addr_eq(*f, hook) && *d == data)
            .ok_or(INVALID)?;
        hooks.remove(i);
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_set_instance_data(
    env: Handle,
    data: Handle,
    cb: Option<Finalize>,
    hint: Handle,
) -> Status {
    active(env, true, |e, _ctx| {
        if e.closing.get() {
            return Err(16);
        }
        e.lifecycle
            .instance
            .set(Some((data, finalizer(cb, data, hint))));
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_get_instance_data(env: Handle, result: *mut Handle) -> Status {
    active(env, true, |e, _ctx| unsafe {
        output(
            result,
            e.lifecycle
                .instance
                .get()
                .map_or(ptr::null_mut(), |(data, _)| data),
        )
    })
}
