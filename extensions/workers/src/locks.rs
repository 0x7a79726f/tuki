//! Web Locks state is shared only by a runtime and its descendants.
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{Arc, Mutex},
};
use tokio::sync::watch;
use tuki_core::{
    op, ops, state,
    values::{Ctx, Error, Object, Promise, Result},
};

const PENDING: u32 = 0;
const GRANTED: u32 = 1;
const UNAVAILABLE: u32 = 2;
const ABORTED: u32 = 3;
const STOLEN: u32 = 4;
const RELEASED: u32 = 5;

struct Entry {
    id: u32,
    client: u32,
    shared: bool,
    status: watch::Sender<u32>,
}

#[derive(Default)]
struct Resource {
    held: Vec<Entry>,
    pending: VecDeque<Entry>,
}

impl Resource {
    fn can_grant(&self, shared: bool) -> bool {
        self.held.is_empty() || (shared && self.held.iter().all(|entry| entry.shared))
    }

    fn advance(&mut self) {
        while let Some(front) = self.pending.front() {
            if !self.can_grant(front.shared) {
                break;
            }
            let entry = self.pending.pop_front().unwrap();
            entry.status.send_replace(GRANTED);
            self.held.push(entry);
        }
    }

    fn empty(&self) -> bool {
        self.held.is_empty() && self.pending.is_empty()
    }

    fn remove(&mut self, id: u32, pending_only: bool) -> bool {
        if let Some(index) = self.pending.iter().position(|entry| entry.id == id) {
            self.pending
                .remove(index)
                .unwrap()
                .status
                .send_replace(ABORTED);
        } else if !pending_only {
            let Some(index) = self.held.iter().position(|entry| entry.id == id) else {
                return false;
            };
            self.held.remove(index).status.send_replace(RELEASED);
        } else {
            return false;
        }
        self.advance();
        true
    }
}

#[derive(Default)]
pub(crate) struct Registry {
    next: u32,
    resources: BTreeMap<String, Resource>,
}

pub(crate) type LockGroup = Arc<Mutex<Registry>>;

pub(crate) struct LockClient {
    group: LockGroup,
    client: u32,
    tickets: HashMap<u32, (String, watch::Receiver<u32>)>,
}

impl LockClient {
    pub(crate) fn new(group: LockGroup, client: u32) -> Self {
        Self {
            group,
            client,
            tickets: HashMap::new(),
        }
    }

    pub(crate) fn group(&self) -> LockGroup {
        self.group.clone()
    }

    fn remove(&mut self, id: u32, pending_only: bool) -> bool {
        let Some((name, _)) = self.tickets.get(&id) else {
            return false;
        };
        let mut registry = self.group.lock().unwrap();
        let removed = registry
            .resources
            .get_mut(name)
            .is_some_and(|resource| resource.remove(id, pending_only));
        if registry.resources.get(name).is_some_and(Resource::empty) {
            registry.resources.remove(name);
        }
        if !pending_only {
            self.tickets.remove(&id);
        }
        removed
    }
}

impl Drop for LockClient {
    fn drop(&mut self) {
        let ids: Vec<u32> = self.tickets.keys().copied().collect();
        for id in ids {
            self.remove(id, false);
        }
    }
}

#[op]
pub fn locks_enqueue(
    ctx: Ctx<'_>,
    name: String,
    shared: bool,
    if_available: bool,
    steal: bool,
) -> Result<u32> {
    state::with_state(ctx, |state| {
        let mut client = state.get_mut::<LockClient>()?;
        let (id, receiver) = {
            let mut registry = client.group.lock().unwrap();
            registry.next = registry
                .next
                .checked_add(1)
                .ok_or_else(|| Error::message("Lock request ID exhausted"))?;
            let id = registry.next;
            let resource = registry.resources.entry(name.clone()).or_default();
            let (status, receiver) = watch::channel(PENDING);
            let entry = Entry {
                id,
                client: client.client,
                shared,
                status,
            };
            if steal {
                for held in resource.held.drain(..) {
                    held.status.send_replace(STOLEN);
                }
                resource.pending.push_front(entry);
                resource.advance();
            } else if if_available && (!resource.pending.is_empty() || !resource.can_grant(shared))
            {
                entry.status.send_replace(UNAVAILABLE);
            } else {
                resource.pending.push_back(entry);
                resource.advance();
            }
            if resource.empty() {
                registry.resources.remove(&name);
            }
            (id, receiver)
        };
        client.tickets.insert(id, (name, receiver));
        Ok(id)
    })
}

#[op]
pub fn locks_wait<'js>(ctx: Ctx<'js>, id: u32, held: bool) -> Result<Promise<'js>> {
    let mut receiver = state::with_state(ctx, |state| {
        state
            .get::<LockClient>()?
            .tickets
            .get(&id)
            .map(|(_, receiver)| receiver.clone())
            .ok_or_else(|| Error::message("Unknown lock request"))
    })?;
    let (promise, _) = ops::spawn_tracked(
        ctx,
        async move {
            let expected = if held { GRANTED } else { PENDING };
            loop {
                let status = *receiver.borrow_and_update();
                if status != expected {
                    return Ok::<u32, String>(status);
                }
                if receiver.changed().await.is_err() {
                    return Ok(RELEASED);
                }
            }
        },
        !held,
    )?;
    Ok(promise)
}

#[op]
pub fn locks_cancel(ctx: Ctx<'_>, id: u32) -> Result<bool> {
    state::with_state(ctx, |state| {
        Ok(state.get_mut::<LockClient>()?.remove(id, true))
    })
}

#[op]
pub fn locks_release(ctx: Ctx<'_>, id: u32) -> Result<()> {
    state::with_state(ctx, |state| {
        state.get_mut::<LockClient>()?.remove(id, false);
        Ok(())
    })
}

#[op]
pub fn locks_status(ctx: Ctx<'_>, id: u32) -> Result<u32> {
    state::with_state(ctx, |state| {
        Ok(state
            .get::<LockClient>()?
            .tickets
            .get(&id)
            .map(|(_, receiver)| *receiver.borrow())
            .unwrap_or(ABORTED))
    })
}

#[op]
pub fn locks_query<'js>(ctx: Ctx<'js>) -> Result<Object<'js>> {
    let (held, pending) = state::with_state(ctx, |state| {
        let client = state.get::<LockClient>()?;
        let registry = client.group.lock().unwrap();
        let mut held = Vec::new();
        let mut pending = Vec::new();
        for (name, resource) in &registry.resources {
            for entry in &resource.held {
                held.push((name.clone(), entry.shared, entry.client));
            }
            for entry in &resource.pending {
                pending.push((name.clone(), entry.shared, entry.client));
            }
        }
        Ok((held, pending))
    })?;
    let convert = |entries: Vec<(String, bool, u32)>| -> Result<Vec<Object<'js>>> {
        entries
            .into_iter()
            .map(|(name, shared, client)| {
                let item = Object::new(ctx)?;
                item.set("name", name)?;
                item.set("mode", if shared { "shared" } else { "exclusive" })?;
                item.set("clientId", client.to_string())?;
                Ok(item)
            })
            .collect()
    };
    let result = Object::new(ctx)?;
    result.set("held", convert(held)?)?;
    result.set("pending", convert(pending)?)?;
    Ok(result)
}
