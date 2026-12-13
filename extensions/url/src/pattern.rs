use std::borrow::Cow;
use std::cell::Cell;
use std::fmt;

use libregex_compiler::ast::Flags;
use libregex_rust::{regex::Regex, vm::VmResult};
use tuki_core::op;
use tuki_core::values::{Ctx, Error, NativeObject, Object, Result, Value};
use urlpattern::component::Component;
use urlpattern::quirks::{StringOrInit, UrlPatternInit};
use urlpattern::regexp::RegExp;
use urlpattern::{RegexSyntax, UrlPattern, UrlPatternOptions};

const COMPONENTS: [&str; 8] = [
    "protocol", "username", "password", "hostname", "port", "pathname", "search", "hash",
];

/// LibRegex is also LibJS's RegExp engine. The parser's default Rust regex
/// implementation is never instantiated by this extension.
struct EcmaRegex {
    source: String,
    regex: Regex,
    failed: Cell<bool>,
}

impl fmt::Debug for EcmaRegex {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_tuple("EcmaRegex")
            .field(&self.source)
            .finish()
    }
}

impl EcmaRegex {
    fn captures<'a>(&self, text: &'a str) -> Result<Option<Vec<Option<&'a str>>>> {
        let input: Vec<u16> = text.encode_utf16().collect();
        let mut offsets = vec![-1; (self.regex.capture_count() as usize + 1) * 2];

        match self.regex.exec_into(&input, 0, &mut offsets) {
            VmResult::NoMatch => return Ok(None),
            VmResult::LimitExceeded | VmResult::Interrupted => {
                return Err(Error::message("RegExp execution limit exceeded"));
            }
            VmResult::Match => {}
        }

        // LibRegex reports UTF-16 offsets; the URLPattern crate borrows UTF-8
        // slices. Canonical components are scalar strings, and Unicode regexes
        // cannot split a surrogate pair.
        let mut byte_offsets = Vec::with_capacity(input.len() + 1);

        for (offset, character) in text.char_indices() {
            byte_offsets.push(offset);

            if character.len_utf16() == 2 {
                byte_offsets.push(offset);
            }
        }

        byte_offsets.push(text.len());

        let mut captures = Vec::with_capacity(self.regex.capture_count() as usize);

        for pair in offsets[2..].as_chunks::<2>().0 {
            if pair[0] < 0 || pair[1] < 0 {
                captures.push(None);
                continue;
            }

            let start = byte_offsets.get(pair[0] as usize).copied();
            let end = byte_offsets.get(pair[1] as usize).copied();
            let capture = start
                .zip(end)
                .and_then(|(start, end)| text.get(start..end))
                .ok_or_else(|| Error::message("Invalid RegExp capture offsets"))?;

            captures.push(Some(capture));
        }

        Ok(Some(captures))
    }
}

impl RegExp for EcmaRegex {
    fn syntax() -> RegexSyntax {
        RegexSyntax::EcmaScript
    }

    fn parse(pattern: &str, flags: &str, _: bool) -> std::result::Result<Self, ()> {
        let regex = Regex::compile(
            pattern,
            Flags {
                unicode_sets: true,
                ignore_case: flags.contains('i'),
                ..Flags::default()
            },
            |_| (),
        )?;

        Ok(Self {
            source: pattern.to_owned(),
            regex,
            failed: Cell::new(false),
        })
    }

    fn matches<'a>(&self, text: &'a str) -> Option<Vec<Option<&'a str>>> {
        match self.captures(text) {
            Ok(captures) => captures,
            Err(_) => {
                // The trait cannot return execution errors. Construction only uses
                // it to test the six short special-scheme names; reject on failure.
                self.failed.set(true);
                None
            }
        }
    }

    fn pattern_string(&self) -> &str {
        &self.source
    }
}

struct PatternComponent {
    pattern: String,
    names: Vec<String>,
    regex: EcmaRegex,
}

#[cfg(test)]
thread_local! {
    pub(crate) static LIVE_PATTERNS: Cell<usize> = const { Cell::new(0) };
}

pub struct PatternState {
    components: [PatternComponent; 8],
    has_regexp_groups: bool,
}

#[cfg(test)]
impl Drop for PatternState {
    fn drop(&mut self) {
        LIVE_PATTERNS.with(|count| count.set(count.get() - 1));
    }
}

fn input(value: Value<'_>) -> Result<StringOrInit<'static>> {
    if let Some(value) = value.as_string() {
        return Ok(StringOrInit::String(Cow::Owned(value)));
    }

    let object = value
        .as_object()
        .ok_or_else(|| Error::type_error("Expected URLPattern input"))?;

    Ok(StringOrInit::Init(UrlPatternInit {
        protocol: object.get("protocol")?,
        username: object.get("username")?,
        password: object.get("password")?,
        hostname: object.get("hostname")?,
        port: object.get("port")?,
        pathname: object.get("pathname")?,
        search: object.get("search")?,
        hash: object.get("hash")?,
        base_url: object.get("baseURL")?,
    }))
}

fn component(component: Component<EcmaRegex>) -> Result<PatternComponent> {
    let regex = component
        .regexp
        .map_err(|error| Error::type_error(error.to_string()))?;

    if regex.failed.get() {
        return Err(Error::type_error(
            "URLPattern RegExp execution limit exceeded",
        ));
    }

    Ok(PatternComponent {
        pattern: component.pattern_string,
        names: component.group_name_list,
        regex,
    })
}

#[op]
pub fn pattern_create<'js>(
    ctx: Ctx<'js>,
    value: Value<'js>,
    base: Option<String>,
    ignore_case: bool,
) -> Result<NativeObject<'js, PatternState>> {
    let init = match input(value)? {
        StringOrInit::String(pattern) => {
            let base = base
                .map(|base| url::Url::parse(&base))
                .transpose()
                .map_err(|error| Error::type_error(error.to_string()))?;

            urlpattern::UrlPatternInit::parse_constructor_string::<EcmaRegex>(&pattern, base)
                .map_err(|error| Error::type_error(error.to_string()))?
        }
        StringOrInit::Init(init) => urlpattern::quirks::process_construct_pattern_input(
            StringOrInit::Init(init),
            base.as_deref(),
        )
        .map_err(|error| Error::type_error(error.to_string()))?,
    };
    let pattern = UrlPattern::<EcmaRegex>::parse(
        init,
        UrlPatternOptions {
            regex_syntax: RegexSyntax::EcmaScript,
            ignore_case,
        },
    )
    .map_err(|error| Error::type_error(error.to_string()))?;
    let has_regexp_groups = pattern.has_regexp_groups();
    let components = [
        component(pattern.protocol)?,
        component(pattern.username)?,
        component(pattern.password)?,
        component(pattern.hostname)?,
        component(pattern.port)?,
        component(pattern.pathname)?,
        component(pattern.search)?,
        component(pattern.hash)?,
    ];

    #[cfg(test)]
    LIVE_PATTERNS.with(|count| count.set(count.get() + 1));

    NativeObject::new(
        ctx,
        PatternState {
            components,
            has_regexp_groups,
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
        result.define(name, component.pattern.as_str())?;
    }

    result.define("hasRegExpGroups", state.has_regexp_groups)?;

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
    let input = urlpattern::quirks::process_match_input(input(value)?, base.as_deref())
        .map_err(|error| Error::type_error(error.to_string()))?;
    let Some((input, _)) = input else {
        return Ok(if test_only {
            ctx.boolean(false)
        } else {
            ctx.null()
        });
    };
    let Some(input) = urlpattern::quirks::parse_match_input(input) else {
        return Ok(if test_only {
            ctx.boolean(false)
        } else {
            ctx.null()
        });
    };
    let inputs = [
        input.protocol,
        input.username,
        input.password,
        input.hostname,
        input.port,
        input.pathname,
        input.search,
        input.hash,
    ];
    let state = state.borrow()?;
    let mut matches = Vec::with_capacity(8);

    for (component, input) in state.components.iter().zip(&inputs) {
        let Some(captures) = component.regex.captures(input)? else {
            return Ok(if test_only {
                ctx.boolean(false)
            } else {
                ctx.null()
            });
        };

        if !test_only {
            matches.push(captures);
        }
    }

    if test_only {
        return Ok(ctx.boolean(true));
    }

    let result = Object::new(ctx)?;

    // Web IDL dictionaries create their members in lexicographic order.
    for index in [7, 3, 2, 5, 4, 0, 6, 1] {
        if index == 2 {
            result.define("inputs", ctx.undefined())?;
        }

        let captures = &matches[index];
        let component = &state.components[index];
        let groups = Object::new(ctx)?;

        for (name, capture) in component.names.iter().zip(captures) {
            groups.define(
                name,
                capture.map_or_else(|| ctx.undefined(), |text| ctx.string(text)),
            )?;
        }

        let matched = Object::new(ctx)?;

        matched.define("groups", groups)?;
        matched.define("input", inputs[index].as_str())?;
        result.define(COMPONENTS[index], matched)?;
    }

    Ok(result.as_value())
}
