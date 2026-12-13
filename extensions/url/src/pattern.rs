use tuki_core::op;
use tuki_core::values::{Ctx, Error, NativeObject, Object, Result, Value};
use tuki_url_native::{Input, Pattern, PatternError};

const COMPONENTS: [&str; 8] = [
    "protocol", "username", "password", "hostname", "port", "pathname", "search", "hash",
];

struct OwnedInput {
    string: Option<String>,
    fields: [Option<String>; 9],
}

impl OwnedInput {
    fn borrowed(&self) -> Input<'_> {
        match &self.string {
            Some(string) => Input::String(string),
            None => Input::Init(std::array::from_fn(|index| self.fields[index].as_deref())),
        }
    }
}

fn input(value: Value<'_>) -> Result<OwnedInput> {
    if let Some(string) = value.as_string() {
        return Ok(OwnedInput {
            string: Some(string),
            fields: std::array::from_fn(|_| None),
        });
    }

    let object = value
        .as_object()
        .ok_or_else(|| Error::type_error("Expected URLPattern input"))?;
    let mut fields: [Option<String>; 9] = std::array::from_fn(|_| None);

    for (index, name) in COMPONENTS.iter().chain([&"baseURL"]).enumerate() {
        fields[index] = object.get(name)?;
    }

    Ok(OwnedInput {
        string: None,
        fields,
    })
}

fn pattern_error(error: PatternError) -> Error {
    match error {
        PatternError::InvalidPattern => Error::type_error(error.to_string()),
        _ => Error::message(error.to_string()),
    }
}

#[cfg(test)]
thread_local! {
    pub(crate) static LIVE_PATTERNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

pub struct PatternState {
    pattern: Pattern,
    components: [String; 8],
}

#[cfg(test)]
impl Drop for PatternState {
    fn drop(&mut self) {
        LIVE_PATTERNS.with(|count| count.set(count.get() - 1));
    }
}

#[op]
pub fn pattern_create<'js>(
    ctx: Ctx<'js>,
    value: Value<'js>,
    base: Option<String>,
    ignore_case: bool,
) -> Result<NativeObject<'js, PatternState>> {
    let input = input(value)?;
    let pattern =
        Pattern::new(input.borrowed(), base.as_deref(), ignore_case).map_err(pattern_error)?;
    let components = pattern.components().map_err(pattern_error)?;

    #[cfg(test)]
    LIVE_PATTERNS.with(|count| count.set(count.get() + 1));

    NativeObject::new(
        ctx,
        PatternState {
            pattern,
            components,
        },
    )
}

#[op]
pub fn pattern_components<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, PatternState>,
) -> Result<Object<'js>> {
    let state = state.borrow()?;
    let result = Object::new(ctx)?;

    for (name, component) in COMPONENTS.iter().zip(&state.components) {
        result.define(name, component.as_str())?;
    }

    result.define("hasRegExpGroups", state.pattern.has_regexp_groups())?;

    Ok(result)
}

#[op]
pub fn pattern_match<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, PatternState>,
    value: Value<'js>,
    base: Option<String>,
    test_only: bool,
) -> Result<Value<'js>> {
    let input = input(value)?;

    if test_only {
        let matched = state
            .borrow_mut()?
            .pattern
            .test(input.borrowed(), base.as_deref())
            .map_err(pattern_error)?;

        return Ok(ctx.boolean(matched));
    }

    let matched = state
        .borrow_mut()?
        .pattern
        .exec(input.borrowed(), base.as_deref())
        .map_err(pattern_error)?;
    let Some(matched) = matched else {
        return Ok(ctx.null());
    };
    let result = Object::new(ctx)?;

    // Web IDL dictionaries enumerate their members lexicographically.
    for index in [7, 3, 2, 5, 4, 0, 6, 1] {
        if index == 2 {
            result.define("inputs", ctx.undefined())?;
        }

        let component = &matched[index];
        let groups = Object::new(ctx)?;

        for (name, capture) in &component.groups {
            groups.define(
                name,
                capture
                    .as_ref()
                    .map_or_else(|| ctx.undefined(), |text| ctx.string(text)),
            )?;
        }

        let value = Object::new(ctx)?;

        value.define("groups", groups)?;
        value.define("input", component.input.as_str())?;
        result.define(COMPONENTS[index], value)?;
    }

    Ok(result.as_value())
}
