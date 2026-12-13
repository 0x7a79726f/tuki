//! HTTP transport for Fetch. JavaScript owns request/response semantics; Rust owns
//! the connection pool, redirects, cancellation of the initial exchange and response bytes.
use std::{
    io,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    task::{Context, Poll},
};

use futures_core::Stream;
use reqwest::{
    Client, Method, Response, Url,
    header::{HeaderMap, HeaderName, HeaderValue},
    redirect::Policy,
};
use tokio::sync::Notify;
use tuki_core::{
    bytes::Bytes as JsBytes,
    op, ops, state,
    values::{Ctx, Error, IntoJs, NativeObject, Object, Promise, Result, Value},
    version,
};
use tuki_streams::native::{ByteSource, Bytes, readable_handle};

#[derive(Default)]
pub struct FetchClient(Option<Client>);

pub fn initialize(ctx: Ctx<'_>) -> Result<()> {
    state::with_state(ctx, |state| {
        state.insert(FetchClient::default())?;
        Ok(())
    })
}

struct CachedResolver(tuki_core::dns_cache::Cache);
impl reqwest::dns::Resolve for CachedResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_owned();
        let cache = self.0.clone();
        Box::pin(async move {
            let addresses = cache.resolve(&host, 0).await?;
            Ok(Box::new(addresses.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn client(ctx: Ctx<'_>) -> Result<Client> {
    let cache = tuki_core::dns_cache::cache(ctx)?;
    state::with_state(ctx, |state| {
        let mut client = state.get_mut::<FetchClient>()?;
        if client.0.is_none() {
            client.0 = Some(
                Client::builder()
                    .dns_resolver(Arc::new(CachedResolver(cache)))
                    .redirect(Policy::none())
                    .no_proxy()
                    .user_agent(format!("Tuki/{}", version::version()))
                    .build()
                    .map_err(|error| Error::type_error(error.to_string()))?,
            );
        }
        Ok(client.0.as_ref().unwrap().clone())
    })
}

#[derive(Default)]
pub struct Abort {
    aborted: AtomicBool,
    notify: Notify,
}

#[op]
pub fn fetch_abort_handle<'js>(ctx: Ctx<'js>) -> Result<NativeObject<'js, Arc<Abort>>> {
    NativeObject::new(ctx, Arc::new(Abort::default()))
}

#[op]
pub fn fetch_abort(handle: NativeObject<'_, Arc<Abort>>) -> Result<()> {
    let abort = handle.borrow()?;
    abort.aborted.store(true, Ordering::Release);
    abort.notify.notify_one();
    Ok(())
}

type ResponseChunks =
    Pin<Box<dyn Stream<Item = std::result::Result<Bytes, reqwest::Error>> + Send>>;

struct HttpSource(ResponseChunks);

impl ByteSource for HttpSource {
    fn poll_read(&mut self, cx: &mut Context<'_>, _: usize) -> Poll<io::Result<Option<Bytes>>> {
        match self.0.as_mut().poll_next(cx) {
            Poll::Ready(Some(Ok(bytes))) => Poll::Ready(Ok(Some(bytes))),
            Poll::Ready(Some(Err(error))) => Poll::Ready(Err(io::Error::other(error))),
            Poll::Ready(None) => Poll::Ready(Ok(None)),
            Poll::Pending => Poll::Pending,
        }
    }
}

struct HttpResponse {
    response: Response,
    urls: Vec<String>,
    null_body: bool,
}

impl<'js> IntoJs<'js> for HttpResponse {
    fn into_js(self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        let status = self.response.status();
        let mut names = Vec::new();
        let mut values = Vec::new();
        for (name, value) in self.response.headers() {
            names.push(name.as_str().to_owned());
            // Fetch header values are ByteStrings, not necessarily UTF-8.
            values.push(
                value
                    .as_bytes()
                    .iter()
                    .map(|byte| char::from(*byte))
                    .collect::<String>(),
            );
        }
        let body = if self.null_body {
            ctx.null()
        } else {
            readable_handle(ctx, HttpSource(Box::pin(self.response.bytes_stream())))?
        };
        vec![
            (status.as_u16() as u32).into_js(ctx)?,
            status.canonical_reason().unwrap_or("").into_js(ctx)?,
            self.urls.into_js(ctx)?,
            names.into_js(ctx)?,
            values.into_js(ctx)?,
            body,
        ]
        .into_js(ctx)
    }
}

fn headers_from_pairs(pairs: Vec<String>) -> Result<HeaderMap> {
    if !pairs.len().is_multiple_of(2) {
        return Err(Error::type_error("Invalid header pairs"));
    }
    let mut headers = HeaderMap::new();
    for pair in pairs.as_chunks::<2>().0 {
        let name = HeaderName::from_bytes(pair[0].as_bytes())
            .map_err(|error| Error::type_error(error.to_string()))?;
        let bytes = pair[1]
            .chars()
            .map(|character| {
                u8::try_from(character as u32)
                    .map_err(|_| Error::type_error("Invalid header ByteString"))
            })
            .collect::<Result<Vec<_>>>()?;
        let value = HeaderValue::from_bytes(&bytes)
            .map_err(|error| Error::type_error(error.to_string()))?;
        headers.append(name, value);
    }
    Ok(headers)
}

fn validate_url(url: &Url) -> std::result::Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only HTTP and HTTPS URLs are supported by fetch".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Fetch URLs cannot contain credentials".into());
    }
    Ok(())
}

fn serialized_url(url: &Url) -> String {
    let mut url = url.clone();
    url.set_fragment(None);
    url.to_string()
}

async fn request(
    client: Client,
    mut url: Url,
    mut method: Method,
    mut headers: HeaderMap,
    mut body: Option<Bytes>,
    replayable: bool,
    redirect: String,
) -> std::result::Result<HttpResponse, String> {
    let mut urls = vec![serialized_url(&url)];
    // The transport owns framing. Do not allow contradictory length or transfer encodings.
    if headers.contains_key("transfer-encoding") {
        return Err("Custom Transfer-Encoding is not supported".into());
    }
    let all_lengths = headers.get_all("content-length");
    let mut lengths = all_lengths.iter();
    if let Some(length) = lengths.next() {
        let length = length
            .to_str()
            .ok()
            .and_then(|text| text.parse::<usize>().ok());
        if lengths.next().is_some() || length != Some(body.as_ref().map_or(0, Bytes::len)) {
            return Err("Content-Length does not match the request body".into());
        }
    }

    loop {
        let mut outgoing = client
            .request(method.clone(), url.clone())
            .headers(headers.clone());
        if let Some(bytes) = &body {
            outgoing = outgoing.body(bytes.clone());
        }
        let response = outgoing.send().await.map_err(|error| error.to_string())?;
        let status = response.status().as_u16();
        let redirected = matches!(status, 301 | 302 | 303 | 307 | 308);

        if !redirected || redirect == "manual" {
            let null_body = method == Method::HEAD || matches!(status, 101 | 103 | 204 | 205 | 304);
            return Ok(HttpResponse {
                response,
                urls,
                null_body,
            });
        }
        if redirect == "error" {
            return Err("Fetch encountered a redirect".into());
        }
        let Some(location) = response.headers().get("location") else {
            let null_body = method == Method::HEAD;
            return Ok(HttpResponse {
                response,
                urls,
                null_body,
            });
        };
        if urls.len() > 20 {
            return Err("Too many redirects".into());
        }
        let location = location
            .to_str()
            .map_err(|_| "Invalid redirect location".to_owned())?;
        let next = url.join(location).map_err(|error| error.to_string())?;
        validate_url(&next)?;

        let rewrite = (matches!(status, 301 | 302) && method == Method::POST)
            || (status == 303 && method != Method::GET && method != Method::HEAD);
        if body.is_some() && !replayable && status != 303 {
            return Err("Cannot redirect a streaming request body".into());
        }
        if rewrite {
            method = Method::GET;
            body = None;
            for name in [
                "content-length",
                "content-type",
                "content-encoding",
                "content-language",
                "content-location",
            ] {
                headers.remove(name);
            }
        }
        if url.origin() != next.origin() {
            // Never forward credentials or a caller-supplied Host to a different origin.
            for name in [
                "authorization",
                "proxy-authorization",
                "cookie",
                "cookie2",
                "host",
            ] {
                headers.remove(name);
            }
        }
        drop(response);
        url = next;
        urls.push(serialized_url(&url));
    }
}

/// Start the exchange. The request arguments are owned snapshots; no JS handles enter Tokio.
#[op]
pub fn fetch_send<'js>(
    ctx: Ctx<'js>,
    handle: NativeObject<'js, Arc<Abort>>,
    url: String,
    method: String,
    headers: Vec<String>,
    body: Option<JsBytes>,
    options: Object<'js>,
) -> Result<Promise<'js>> {
    let replayable: bool = options.get("replayable")?;
    let redirect: String = options.get("redirect")?;
    let abort = Arc::clone(&*handle.borrow()?);
    let url = Url::parse(&url).map_err(|error| Error::type_error(error.to_string()))?;
    validate_url(&url).map_err(Error::type_error)?;
    let method = Method::from_bytes(method.as_bytes())
        .map_err(|error| Error::type_error(error.to_string()))?;
    let headers = headers_from_pairs(headers)?;
    let body = body.map(|bytes| Bytes::from(bytes.0));
    let tls: Option<NativeObject<'js, tuki_tls::Config>> = options.get("tls")?;
    let client = if let Some(tls) = tls {
        let config = tls.borrow()?.client()?;
        let timeout: u32 = options.get("tlsTimeout")?;
        let cache = tuki_core::dns_cache::cache(ctx)?;
        // Custom trust and identity must not share the default client pool.
        Client::builder()
            .dns_resolver(Arc::new(CachedResolver(cache)))
            .redirect(Policy::none())
            .no_proxy()
            .user_agent(format!("Tuki/{}", version::version()))
            .connect_timeout(std::time::Duration::from_millis(u64::from(timeout)))
            .use_preconfigured_tls((*config).clone())
            .build()
            .map_err(|e| Error::type_error(e.to_string()))?
    } else {
        client(ctx)?
    };
    ops::spawn(ctx, async move {
        if abort.aborted.load(Ordering::Acquire) {
            return Err("Fetch aborted".to_owned());
        }
        tokio::select! {
            biased;
            _ = abort.notify.notified() => Err("Fetch aborted".to_owned()),
            result = request(client, url, method, headers, body, replayable, redirect) => result,
        }
    })
}
