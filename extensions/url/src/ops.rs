use tuki_core::op;
use tuki_core::values::{
    Array, Ctx, Error, JsString, NativeObject, Object, Result, Uint8Array, Value, Values,
};
use tuki_url_native::{Url, UrlSearchParams};

/// The same native handle is retained by a URL and its associated search parameters.
/// It contains no JavaScript roots, so cycles remain collectible by the VM.
pub struct UrlState {
    url: Option<Url>,
    params: Option<UrlSearchParams>,
}

fn parse_params(input: &str) -> Result<UrlSearchParams> {
    // Ada's query parser preserves arbitrary decoded bytes, while the official
    // bindings expose them as &str without UTF-8 validation. Decode with the
    // WHATWG form parser first, including replacement of malformed UTF-8, so
    // every name and value passed to Ada is a valid scalar string.
    let mut params =
        UrlSearchParams::parse("").map_err(|_| Error::type_error("Invalid search parameters"))?;
    let input = input.strip_prefix('?').unwrap_or(input);

    for (name, value) in form_urlencoded::parse(input.as_bytes()) {
        params.append(&name, &value);
    }

    Ok(params)
}

#[cfg(test)]
thread_local! {
    pub(crate) static LIVE_URLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
impl Drop for UrlState {
    fn drop(&mut self) {
        LIVE_URLS.with(|count| count.set(count.get() - 1));
    }
}

impl UrlState {
    fn new(url: Option<Url>, params: Option<UrlSearchParams>) -> Self {
        #[cfg(test)]
        LIVE_URLS.with(|count| count.set(count.get() + 1));

        Self { url, params }
    }

    fn params(&mut self) -> Result<&mut UrlSearchParams> {
        if self.params.is_none() {
            let search = self.url.as_ref().map_or("", Url::search);
            self.params = Some(parse_params(search)?);
        }

        self.params
            .as_mut()
            .ok_or_else(|| Error::message("Missing search parameters"))
    }

    fn synchronize(&mut self) {
        if let (Some(url), Some(params)) = (&mut self.url, &self.params) {
            let search = params.to_string();

            url.set_search(Some(&search));
        }
    }
}

#[op]
pub fn url_parse<'js>(
    ctx: Ctx<'js>,
    input: JsString<'js>,
    base: Option<JsString<'js>>,
    target: Option<Object<'js>>,
) -> Result<Option<NativeObject<'js, UrlState>>> {
    let parsed = with_url_input(&input, base.as_ref(), |input, base| {
        Url::parse(input, base).ok()
    });
    let Some(url) = parsed else {
        return Ok(None);
    };

    if let Some(target) = target {
        tuki_core::structured_data::mark_uncloneable(target)?;
    }

    NativeObject::new(ctx, UrlState::new(Some(url), None)).map(Some)
}

fn with_url_input<R>(
    input: &JsString<'_>,
    base: Option<&JsString<'_>>,
    operation: impl FnOnce(&str, Option<&str>) -> R,
) -> R {
    input.with_utf8(|input| match base {
        Some(base) => base.with_utf8(|base| operation(input, Some(base))),
        None => operation(input, None),
    })
}

#[op]
pub fn url_can_parse(input: JsString<'_>, base: Option<JsString<'_>>) -> bool {
    with_url_input(&input, base.as_ref(), |input, base| {
        Url::can_parse(input, base)
    })
}

#[op]
pub fn url_get<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, UrlState>,
    component: String,
) -> Result<Value<'js>> {
    let state = state.borrow()?;
    let url = state
        .url
        .as_ref()
        .ok_or_else(|| Error::type_error("Expected a URL"))?;

    let value = match component.as_str() {
        "href" => url.href(),
        "origin" => return Ok(ctx.string(&url.origin())),
        "protocol" => url.protocol(),
        "username" => url.username(),
        "password" => url.password(),
        "host" => url.host(),
        "hostname" => url.hostname(),
        "port" => url.port(),
        "pathname" => url.pathname(),
        "search" => url.search(),
        "hash" => url.hash(),
        _ => return Err(Error::type_error("Unknown URL component")),
    };

    Ok(ctx.string(value))
}

#[op]
pub fn url_snapshot<'js>(ctx: Ctx<'js>, state: NativeObject<'js, UrlState>) -> Result<Object<'js>> {
    let state = state.borrow()?;
    let url = state
        .url
        .as_ref()
        .ok_or_else(|| Error::type_error("Expected a URL"))?;
    let href = url.href();
    let components = url.components();
    let end = href.len() as u32;
    let offsets = [
        components.protocol_end,
        components.username_end,
        components.host_start,
        components.host_end,
        components.pathname_start.unwrap_or(end),
        components.search_start.unwrap_or(end),
        components.hash_start.unwrap_or(end),
    ];
    let ascii = href.is_ascii();
    let values = Values::new(ctx);

    values.push(ctx.string(href))?;

    for offset in offsets {
        // Ada reports byte offsets. WHATWG serialization is ASCII, but keep
        // this conversion correct if an upstream serializer preserves Unicode.
        let offset = if ascii {
            offset as usize
        } else {
            href.get(..offset as usize)
                .ok_or_else(|| Error::message("Invalid URL component offset"))?
                .encode_utf16()
                .count()
        };

        values.push(ctx.number(offset as f64))?;
    }

    Array::from_values(ctx, &values)
}

#[op]
pub fn url_set(state: NativeObject<'_, UrlState>, component: String, value: String) -> Result<()> {
    let mut state = state.borrow_mut()?;
    let url = state
        .url
        .as_mut()
        .ok_or_else(|| Error::type_error("Expected a URL"))?;

    // Except for href, invalid setters leave the URL unchanged rather than throwing.
    match component.as_str() {
        "href" => url
            .set_href(&value)
            .map_err(|_| Error::type_error("Invalid URL"))?,
        "protocol" => {
            let _ = url.set_protocol(&value);
        }
        "username" => {
            let _ = url.set_username(Some(&value));
        }
        "password" => {
            let _ = url.set_password(Some(&value));
        }
        "host" => {
            let _ = url.set_host(Some(&value));
        }
        "hostname" => {
            let _ = url.set_hostname(Some(&value));
        }
        "port" => {
            let _ = url.set_port(Some(&value));
        }
        "pathname" => {
            let _ = url.set_pathname(Some(&value));
        }
        "search" => url.set_search(Some(&value)),
        "hash" => url.set_hash(Some(&value)),
        _ => return Err(Error::type_error("Unknown URL component")),
    }

    if matches!(component.as_str(), "href" | "search") {
        state.params = None;
    }

    Ok(())
}

#[op]
pub fn params_create<'js>(
    ctx: Ctx<'js>,
    input: String,
    entries: Option<Vec<String>>,
) -> Result<NativeObject<'js, UrlState>> {
    let mut params = parse_params(&input)?;

    if let Some(entries) = entries {
        if entries.len() % 2 != 0 {
            return Err(Error::type_error("Expected name/value pairs"));
        }

        for pair in entries.as_chunks::<2>().0 {
            params.append(&pair[0], &pair[1]);
        }
    }

    NativeObject::new(ctx, UrlState::new(None, Some(params)))
}

#[op]
pub fn params_entries(state: NativeObject<'_, UrlState>) -> Result<Vec<String>> {
    let mut state = state.borrow_mut()?;
    let params = state.params()?;
    let mut entries = Vec::with_capacity(params.len().saturating_mul(2));

    for (key, value) in params.entries() {
        entries.push(key.to_owned());
        entries.push(value.to_owned());
    }

    Ok(entries)
}

#[op]
pub fn params_size(state: NativeObject<'_, UrlState>) -> Result<usize> {
    Ok(state.borrow_mut()?.params()?.len())
}

#[op]
pub fn params_string(state: NativeObject<'_, UrlState>) -> Result<String> {
    Ok(state.borrow_mut()?.params()?.to_string())
}

#[op]
pub fn params_get(state: NativeObject<'_, UrlState>, name: String) -> Result<Option<String>> {
    Ok(state.borrow_mut()?.params()?.get(&name).map(str::to_owned))
}

#[op]
pub fn params_get_all(state: NativeObject<'_, UrlState>, name: String) -> Result<Vec<String>> {
    let mut state = state.borrow_mut()?;
    let values = state.params()?.get_all(&name);

    Ok((0..values.len())
        .filter_map(|index| values.get(index).map(str::to_owned))
        .collect())
}

#[op]
pub fn params_has(
    state: NativeObject<'_, UrlState>,
    name: String,
    value: Option<String>,
) -> Result<bool> {
    let mut state = state.borrow_mut()?;
    let params = state.params()?;

    Ok(match value {
        Some(value) => params.contains(&name, &value),
        None => params.contains_key(&name),
    })
}

#[op]
pub fn params_mutate(
    state: NativeObject<'_, UrlState>,
    operation: String,
    name: String,
    value: Option<String>,
) -> Result<()> {
    let mut state = state.borrow_mut()?;
    let params = state.params()?;

    match operation.as_str() {
        "append" => params.append(&name, value.as_deref().unwrap_or_default()),
        "set" => params.set(&name, value.as_deref().unwrap_or_default()),
        "delete" => match value {
            Some(value) => params.remove(&name, &value),
            None => params.remove_key(&name),
        },
        "sort" => params.sort(),
        _ => return Err(Error::type_error("Unknown search parameter operation")),
    }

    state.synchronize();

    Ok(())
}

#[op]
pub fn domain_to_ascii(input: String) -> String {
    domain_ascii(&input)
}

fn domain_ascii(input: &str) -> String {
    // Node's helpers use WHATWG host parsing, including IPv4 normalization and
    // forbidden host code points, rather than the raw UTS 46 operation alone.
    if input.is_empty() {
        return String::new();
    }

    let Ok(mut url) = Url::parse("ws://x", None) else {
        return String::new();
    };

    if url.set_hostname(Some(input)).is_err() {
        return String::new();
    }

    url.hostname().to_owned()
}

#[op]
pub fn domain_to_unicode(input: String) -> String {
    let ascii = domain_ascii(&input);

    tuki_url_native::Idna::unicode(&ascii)
}

#[op]
pub fn idna_to_ascii(input: String) -> String {
    tuki_url_native::Idna::ascii(&input)
}

#[op]
pub fn url_mark(object: Object<'_>) -> Result<()> {
    tuki_core::structured_data::mark_uncloneable(object)
}

#[op]
pub fn file_url_from_path(
    input: String,
    windows: bool,
    hostname: Option<String>,
) -> Result<String> {
    let mut encoded = String::with_capacity(input.len().saturating_add(7));

    encoded.push_str("file://");

    for character in input.chars() {
        if windows && character == '\\' {
            encoded.push('/');
        } else if matches!(
            character,
            '\0' | '\t'
                | '\n'
                | '\r'
                | ' '
                | '"'
                | '#'
                | '%'
                | '?'
                | '['
                | '\\'
                | ']'
                | '^'
                | '|'
                | '~'
        ) {
            use std::fmt::Write;

            write!(encoded, "%{:02X}", u32::from(character))
                .map_err(|_| Error::message("Cannot encode file URL"))?;
        } else {
            encoded.push(character);
        }
    }

    let mut url = Url::parse(&encoded, None)
        .map_err(|_| Error::type_error("Invalid URL").with_code("ERR_INVALID_URL"))?;

    if let Some(hostname) = hostname {
        url.set_hostname(Some(&hostname))
            .map_err(|_| Error::type_error("Invalid URL").with_code("ERR_INVALID_URL"))?;
    }

    Ok(url.href().to_owned())
}

#[op]
pub fn percent_decode<'js>(ctx: Ctx<'js>, input: String) -> Result<Uint8Array<'js>> {
    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = char::from(bytes[index + 1]).to_digit(16);
            let low = char::from(bytes[index + 2]).to_digit(16);

            if let Some((high, low)) = high.zip(low) {
                decoded.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }

        decoded.push(bytes[index]);
        index += 1;
    }

    Uint8Array::new(ctx, &decoded)
}
