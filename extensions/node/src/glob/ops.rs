use std::{
    collections::{HashMap, VecDeque},
    rc::Rc,
};

use tuki_core::{
    op, state,
    values::{Ctx, IntoJs, JsString, NativeObject, Result, Value},
};

use super::{Matcher, Options, Units, matcher::Part};

/// Node keeps up to 250 `matchesGlob()` matchers per process and removes the oldest
/// once the cache reaches that size. Tuki keeps the same cache per runtime.
const CACHE_LIMIT: usize = 250;

/// Node ignores case on macOS and Windows hosts, for both path flavors.
const HOST_NOCASE: bool = cfg!(any(target_os = "macos", windows));

#[derive(Default)]
struct MatcherCache {
    matchers: HashMap<(bool, Units), Rc<Matcher>>,
    order: VecDeque<(bool, Units)>,
}

impl MatcherCache {
    fn insert(&mut self, key: (bool, Units), matcher: Rc<Matcher>) {
        self.order.push_back(key.clone());
        self.matchers.insert(key, matcher);

        if self.matchers.len() >= CACHE_LIMIT
            && let Some(oldest) = self.order.pop_front()
        {
            self.matchers.remove(&oldest);
        }
    }
}

fn cached_matcher(ctx: Ctx<'_>, pattern: Units, windows: bool) -> Result<Rc<Matcher>> {
    let key = (windows, pattern);
    let cached = state::with_state(ctx, |state| {
        Ok(state
            .get::<MatcherCache>()
            .ok()
            .and_then(|cache| cache.matchers.get(&key).cloned()))
    })?;

    if let Some(matcher) = cached {
        return Ok(matcher);
    }

    let options = Options {
        windows,
        nocase: HOST_NOCASE,
        nocase_magic_only: true,
    };
    let matcher = Rc::new(Matcher::new(&key.1, options)?);

    let expanded_units: usize = matcher.glob_parts().iter().flatten().map(Vec::len).sum();

    if key.1.len() > 4096 || expanded_units > 64 * 1024 {
        return Ok(matcher);
    }

    state::with_state(ctx, |state| {
        if state.get::<MatcherCache>().is_err() {
            state.insert(MatcherCache::default())?;
        }

        state
            .get_mut::<MatcherCache>()?
            .insert(key, matcher.clone());

        Ok(())
    })?;

    Ok(matcher)
}

/// `path.matchesGlob()` after argument validation.
#[op]
pub fn path_match_glob(
    ctx: Ctx<'_>,
    path: JsString<'_>,
    pattern: JsString<'_>,
    windows: bool,
) -> Result<bool> {
    let matcher = cached_matcher(ctx, pattern.to_utf16_units(), windows)?;

    Ok(matcher.matches(&path.to_utf16_units())?)
}

/// Compiles a pattern for `fs.glob()`, like `createMatcher()` in Node's
/// lib/internal/fs/glob.js.
#[op]
pub fn glob_compile<'js>(
    ctx: Ctx<'js>,
    pattern: JsString<'js>,
    windows: bool,
    nocase: bool,
    nocase_magic_only: bool,
) -> Result<NativeObject<'js, Matcher>> {
    let options = Options {
        windows,
        nocase,
        nocase_magic_only,
    };
    let matcher = Matcher::new(&pattern.to_utf16_units(), options)?;

    NativeObject::new(ctx, matcher)
}

/// The compiled sets: a string for a literal part, `null` for `**` and `true` for a
/// part that only `globTest()` can match.
#[op]
pub fn glob_sets<'js>(ctx: Ctx<'js>, matcher: NativeObject<'js, Matcher>) -> Result<Value<'js>> {
    let matcher = matcher.borrow()?;
    let mut sets = Vec::with_capacity(matcher.sets().len());

    for parts in matcher.sets() {
        let parts: Vec<Value<'js>> = parts
            .iter()
            .map(|part| match part {
                Part::Literal(text) => ctx.string_from_utf16(text),
                Part::Globstar => ctx.null(),
                Part::Pattern(_) => ctx.boolean(true),
            })
            .collect();

        sets.push(parts.into_js(ctx)?);
    }

    sets.into_js(ctx)
}

/// The preprocessed glob text of each set, which `fs.glob()` uses in cache keys.
#[op]
pub fn glob_parts<'js>(ctx: Ctx<'js>, matcher: NativeObject<'js, Matcher>) -> Result<Value<'js>> {
    let matcher = matcher.borrow()?;
    let mut sets = Vec::with_capacity(matcher.glob_parts().len());

    for parts in matcher.glob_parts() {
        let parts: Vec<Value<'js>> = parts
            .iter()
            .map(|part| ctx.string_from_utf16(part))
            .collect();

        sets.push(parts.into_js(ctx)?);
    }

    sets.into_js(ctx)
}

#[op]
pub fn glob_test(
    matcher: NativeObject<'_, Matcher>,
    set: u32,
    index: u32,
    name: JsString<'_>,
) -> Result<bool> {
    let matcher = matcher.borrow()?;

    Ok(matcher.test_part(set as usize, index as usize, &name.to_utf16_units())?)
}

#[op]
pub fn glob_match(matcher: NativeObject<'_, Matcher>, path: JsString<'_>) -> Result<bool> {
    let matcher = matcher.borrow()?;

    Ok(matcher.matches(&path.to_utf16_units())?)
}
