//! Per-runtime outbound DNS cache. OS lookup remains the source of truth.
//! Only connection lookups use this cache; node:dns.lookup bypasses it.
use crate::{
    state,
    values::{Ctx, Result},
};
use std::{
    collections::HashMap,
    io,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

const CAPACITY: usize = 256;
const TTL: Duration = Duration::from_secs(30);
type Answer = std::result::Result<Vec<SocketAddr>, (io::ErrorKind, String)>;
type SharedAnswer = Arc<Answer>;

#[derive(Clone)]
enum Entry {
    Pending(watch::Receiver<Option<SharedAnswer>>),
    Ready(Instant, Vec<SocketAddr>),
}
#[derive(Default, Clone, Copy)]
pub struct Stats {
    pub completed: u64,
    pub inflight: u64,
    pub misses: u64,
    pub errors: u64,
    pub total: u64,
    pub size: usize,
}
#[derive(Default)]
struct Inner {
    entries: HashMap<String, Entry>,
    stats: Stats,
}
#[derive(Clone, Default)]
pub struct Cache(Arc<Mutex<Inner>>);

impl Cache {
    fn prune(inner: &mut Inner) {
        inner
            .entries
            .retain(|_, entry| !matches!(entry, Entry::Ready(at, _) if at.elapsed() >= TTL));
    }
    pub fn stats(&self) -> Stats {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Self::prune(&mut inner);
        Stats {
            size: inner.entries.len(),
            ..inner.stats
        }
    }
    pub fn invalidate(&self, host: &str) {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        inner.stats.errors += 1;
        if matches!(
            inner.entries.get(&host.to_ascii_lowercase()),
            Some(Entry::Ready(..))
        ) {
            inner.entries.remove(&host.to_ascii_lowercase());
        }
    }
    pub async fn resolve(&self, host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
        if let Ok(ip) = host.parse::<IpAddr>() {
            return Ok(vec![SocketAddr::new(ip, port)]);
        }
        let key = host.to_ascii_lowercase();
        let mut rx = {
            let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
            Self::prune(&mut inner);
            inner.stats.total += 1;
            match inner.entries.get(&key).cloned() {
                Some(Entry::Ready(_, addresses)) => {
                    inner.stats.completed += 1;
                    return Ok(with_port(addresses, port));
                }
                Some(Entry::Pending(rx)) => {
                    inner.stats.inflight += 1;
                    rx
                }
                None => {
                    inner.stats.misses += 1;
                    if inner.entries.len() >= CAPACITY {
                        let oldest = inner
                            .entries
                            .iter()
                            .filter_map(|(key, entry)| match entry {
                                Entry::Ready(at, _) => Some((key.clone(), *at)),
                                _ => None,
                            })
                            .min_by_key(|(_, at)| *at)
                            .map(|(key, _)| key);
                        if let Some(oldest) = oldest {
                            inner.entries.remove(&oldest);
                        }
                    }
                    let (tx, rx) = watch::channel(None);
                    let tracked = inner.entries.len() < CAPACITY;
                    if tracked {
                        inner
                            .entries
                            .insert(key.clone(), Entry::Pending(rx.clone()));
                    }
                    let cache = self.clone();
                    let name = host.to_owned();
                    // The worker outlives any individual waiter: cancellation of one TCP
                    // connection cannot cancel an unrelated lookup of the same hostname.
                    tokio::spawn(async move {
                        let answer = match tokio::net::lookup_host((name.as_str(), 0)).await {
                            Ok(iter) => {
                                let addresses: Vec<_> = iter.collect();
                                if addresses.is_empty() {
                                    Err((io::ErrorKind::NotFound, "No addresses".into()))
                                } else {
                                    Ok(addresses)
                                }
                            }
                            Err(error) => Err((error.kind(), error.to_string())),
                        };
                        let answer = Arc::new(answer);
                        {
                            let mut inner = cache.0.lock().unwrap_or_else(|e| e.into_inner());
                            if tracked {
                                match answer.as_ref() {
                                    Ok(addresses) => {
                                        inner.entries.insert(
                                            key,
                                            Entry::Ready(Instant::now(), addresses.clone()),
                                        );
                                    }
                                    Err(_) => {
                                        inner.entries.remove(&key);
                                    }
                                }
                            }
                            if answer.is_err() {
                                inner.stats.errors += 1;
                            }
                        }
                        tx.send_replace(Some(answer));
                    });
                    rx
                }
            }
        };
        loop {
            let value = rx.borrow_and_update().clone();
            if let Some(answer) = value {
                return match answer.as_ref() {
                    Ok(addresses) => Ok(with_port(addresses.clone(), port)),
                    Err((kind, message)) => Err(io::Error::new(*kind, message.clone())),
                };
            }
            rx.changed()
                .await
                .map_err(|_| io::Error::other("DNS lookup cancelled"))?;
        }
    }
}
fn with_port(mut addresses: Vec<SocketAddr>, port: u16) -> Vec<SocketAddr> {
    for addr in &mut addresses {
        addr.set_port(port);
    }
    addresses
}

pub fn cache(ctx: Ctx<'_>) -> Result<Cache> {
    state::with_state(ctx, |state| {
        if let Ok(cache) = state.get::<Cache>() {
            return Ok(cache.clone());
        }
        let cache = Cache::default();
        state.insert(cache.clone())?;
        Ok(cache)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn lookup_cache_is_bounded_and_port_independent() {
        let cache = Cache::default();
        let (a, b) = tokio::join!(
            cache.resolve("localhost", 80),
            cache.resolve("localhost", 443)
        );
        assert!(a.unwrap().iter().all(|a| a.port() == 80));
        assert!(b.unwrap().iter().all(|a| a.port() == 443));
        assert_eq!(cache.stats().misses, 1);
        assert_eq!(cache.stats().inflight + cache.stats().completed, 1);
        cache.resolve("localhost", 53).await.unwrap();
        assert_eq!(cache.stats().completed + cache.stats().inflight, 2);
        cache.invalidate("localhost");
        assert_eq!(cache.stats().size, 0);
    }
}
