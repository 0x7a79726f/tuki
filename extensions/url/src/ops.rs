use ada_url::{Url, UrlSearchParams};
use tuki_core::op;
use tuki_core::values::{Ctx, Error, NativeObject, Result};

/// The same native handle is retained by a URL and its associated search parameters.
/// It contains no JavaScript roots, so cycles remain collectible by the VM.
pub struct UrlState {
    url: Option<Url>,
    params: Option<UrlSearchParams>,
}

impl UrlState {
    fn params(&mut self) -> Result<&mut UrlSearchParams> {
        if self.params.is_none() {
            let search = self.url.as_ref().map_or("", Url::search);
            self.params = Some(
                UrlSearchParams::parse(search)
                    .map_err(|_| Error::type_error("Invalid search parameters"))?,
            );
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
    input: String,
    base: Option<String>,
) -> Result<Option<NativeObject<'js, UrlState>>> {
    let Ok(url) = Url::parse(&input, base.as_deref()) else {
        return Ok(None);
    };

    NativeObject::new(
        ctx,
        UrlState {
            url: Some(url),
            params: None,
        },
    )
    .map(Some)
}

#[op]
pub fn url_can_parse(input: String, base: Option<String>) -> bool {
    Url::can_parse(&input, base.as_deref())
}

#[op]
pub fn url_get(state: NativeObject<'_, UrlState>, component: String) -> Result<String> {
    let state = state.borrow()?;
    let url = state
        .url
        .as_ref()
        .ok_or_else(|| Error::type_error("Expected a URL"))?;

    Ok(match component.as_str() {
        "href" => url.href().into(),
        "origin" => url.origin(),
        "protocol" => url.protocol().into(),
        "username" => url.username().into(),
        "password" => url.password().into(),
        "host" => url.host().into(),
        "hostname" => url.hostname().into(),
        "port" => url.port().into(),
        "pathname" => url.pathname().into(),
        "search" => url.search().into(),
        "hash" => url.hash().into(),
        _ => return Err(Error::type_error("Unknown URL component")),
    })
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
    let mut params = UrlSearchParams::parse(&input)
        .map_err(|_| Error::type_error("Invalid search parameters"))?;

    if let Some(entries) = entries {
        if entries.len() % 2 != 0 {
            return Err(Error::type_error("Expected name/value pairs"));
        }

        for pair in entries.chunks_exact(2) {
            params.append(&pair[0], &pair[1]);
        }
    }

    NativeObject::new(
        ctx,
        UrlState {
            url: None,
            params: Some(params),
        },
    )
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

    ada_url::Idna::unicode(&ascii)
}
