//! Bounds how many exchanges wait for JavaScript in the event loop's completion queue.
//!
//! Taking and returning credit touches only atomics while no connection waits. Waiting
//! connections queue in FIFO order behind a lock, and only the front of the queue may
//! take credit, so connections are served in the order they started waiting.

use std::{
    collections::VecDeque,
    future::Future,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll, Waker},
};

#[cfg(feature = "loom")]
use loom::sync::{
    Mutex, MutexGuard,
    atomic::{AtomicUsize, Ordering},
};
#[cfg(not(feature = "loom"))]
use std::sync::{
    Mutex, MutexGuard,
    atomic::{AtomicUsize, Ordering},
};

/// Set in `state` while connections wait in the queue. It sits above every count.
const WAITERS: usize = 1 << (usize::BITS - 1);

pub(crate) struct Credit {
    limit: usize,
    /// The credit in use, with [`WAITERS`] set while the queue is not empty. Keeping
    /// both in one word totally orders a release against a waiter joining the queue:
    /// either the release sees the flag and wakes the queue, or the waiter's own update
    /// observes the returned credit.
    state: AtomicUsize,
    queue: Mutex<Queue>,
}

#[derive(Default)]
struct Queue {
    next_id: u64,
    waiters: VecDeque<(u64, Waker)>,
}

impl Credit {
    pub(crate) fn new(limit: usize) -> Arc<Self> {
        assert!(limit > 0 && limit < WAITERS, "invalid credit limit");

        Arc::new(Self {
            limit,
            state: AtomicUsize::new(0),
            queue: Mutex::new(Queue::default()),
        })
    }

    /// Wait for one unit of credit. Dropping the future gives up its place in the queue.
    pub(crate) fn acquire(self: &Arc<Self>) -> Acquire {
        Acquire {
            credit: self.clone(),
            id: None,
        }
    }

    /// Take credit only while nobody waits, so new exchanges cannot pass waiting ones.
    fn try_take_unqueued(&self) -> bool {
        self.state
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |state| {
                (state & WAITERS == 0 && state < self.limit).then_some(state + 1)
            })
            .is_ok()
    }

    /// Take credit for the front of the queue. The caller holds the queue lock.
    fn try_take_queued(&self) -> bool {
        self.state
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |state| {
                (state & !WAITERS < self.limit).then_some(state + 1)
            })
            .is_ok()
    }

    fn release(&self) {
        let previous = self.state.fetch_sub(1, Ordering::AcqRel);

        if previous & WAITERS != 0 {
            let queue = self.lock();

            Self::wake_front(&queue);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Queue> {
        // The lock guards plain collection updates that cannot panic halfway through, so
        // a poisoned queue is still consistent.
        self.queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn wake_front(queue: &Queue) {
        if let Some((_, waker)) = queue.waiters.front() {
            waker.wake_by_ref();
        }
    }

    /// Update the waiter flag after the queue changed, and wake the new front if credit
    /// is left. Without the wake, two releases that both woke the same waiter would leave
    /// the second unit of credit unused. The caller holds the queue lock.
    fn queue_changed(&self, queue: &Queue) {
        if queue.waiters.is_empty() {
            self.state.fetch_and(!WAITERS, Ordering::AcqRel);
        } else if self.state.load(Ordering::Acquire) & !WAITERS < self.limit {
            Self::wake_front(queue);
        }
    }
}

/// One unit of credit, returned when dropped.
pub(crate) struct CreditGuard(Arc<Credit>);

impl Drop for CreditGuard {
    fn drop(&mut self) {
        self.0.release();
    }
}

pub(crate) struct Acquire {
    credit: Arc<Credit>,
    /// The ticket in the queue, set while this future waits.
    id: Option<u64>,
}

impl Acquire {
    fn granted(&mut self, queue: &mut Queue) -> CreditGuard {
        queue.waiters.pop_front();
        self.id = None;
        self.credit.queue_changed(queue);

        CreditGuard(self.credit.clone())
    }
}

impl Future for Acquire {
    type Output = CreditGuard;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<CreditGuard> {
        let this = self.get_mut();
        let credit = this.credit.clone();

        let Some(id) = this.id else {
            if credit.try_take_unqueued() {
                return Poll::Ready(CreditGuard(credit));
            }

            let mut queue = credit.lock();
            let id = queue.next_id;

            queue.next_id += 1;
            queue.waiters.push_back((id, cx.waker().clone()));
            this.id = Some(id);
            // Publish the waiter before checking for credit, so a release that this check
            // misses sees the flag and wakes the queue.
            credit.state.fetch_or(WAITERS, Ordering::AcqRel);

            if queue.waiters.len() == 1 && credit.try_take_queued() {
                return Poll::Ready(this.granted(&mut queue));
            }

            return Poll::Pending;
        };

        let mut queue = credit.lock();
        let front = queue.waiters.front().map(|(front, _)| *front) == Some(id);

        if front && credit.try_take_queued() {
            return Poll::Ready(this.granted(&mut queue));
        }

        if let Some((_, waker)) = queue.waiters.iter_mut().find(|(entry, _)| *entry == id)
            && !waker.will_wake(cx.waker())
        {
            *waker = cx.waker().clone();
        }

        Poll::Pending
    }
}

impl Drop for Acquire {
    fn drop(&mut self) {
        let Some(id) = self.id else {
            return;
        };
        let mut queue = self.credit.lock();

        queue.waiters.retain(|(entry, _)| *entry != id);
        // A cancelled front waiter may have been woken for credit it will not take.
        self.credit.queue_changed(&queue);
    }
}

#[cfg(all(test, not(feature = "loom")))]
mod tests {
    use super::*;
    use std::task::Waker;

    fn poll(future: &mut Acquire) -> Poll<CreditGuard> {
        let mut context = Context::from_waker(Waker::noop());

        Pin::new(future).poll(&mut context)
    }

    #[test]
    fn credit_is_returned_when_the_guard_drops() {
        let credit = Credit::new(1);
        let first = poll(&mut credit.acquire());
        let mut second = credit.acquire();

        assert!(first.is_ready());
        assert!(poll(&mut second).is_pending());

        drop(first);

        assert!(poll(&mut second).is_ready());
    }

    #[test]
    fn waiters_take_credit_in_the_order_they_started_waiting() {
        let credit = Credit::new(1);
        let held = poll(&mut credit.acquire());
        let mut first = credit.acquire();
        let mut second = credit.acquire();

        assert!(poll(&mut first).is_pending());
        assert!(poll(&mut second).is_pending());

        drop(held);

        // The second waiter is not at the front, so it cannot take the released credit.
        assert!(poll(&mut second).is_pending());
        assert!(poll(&mut first).is_ready());
    }

    #[test]
    fn a_new_acquire_queues_behind_existing_waiters() {
        let credit = Credit::new(1);
        let held = poll(&mut credit.acquire());
        let mut waiting = credit.acquire();

        assert!(poll(&mut waiting).is_pending());

        drop(held);

        assert!(poll(&mut credit.acquire()).is_pending());
        assert!(poll(&mut waiting).is_ready());
    }

    #[test]
    fn a_cancelled_waiter_leaves_the_queue() {
        let credit = Credit::new(1);
        let held = poll(&mut credit.acquire());
        let mut cancelled = credit.acquire();
        let mut next = credit.acquire();

        assert!(poll(&mut cancelled).is_pending());
        assert!(poll(&mut next).is_pending());

        drop(cancelled);
        drop(held);

        assert!(poll(&mut next).is_ready());
        assert_eq!(credit.state.load(Ordering::SeqCst), 0);
    }
}

#[cfg(all(test, feature = "loom"))]
mod loom_tests {
    use super::*;
    use loom::{future::block_on, thread};

    #[test]
    fn a_release_wakes_a_waiting_connection() {
        loom::model(|| {
            let credit = Credit::new(1);
            let held = block_on(credit.acquire());
            let waiter = {
                let credit = credit.clone();

                thread::spawn(move || drop(block_on(credit.acquire())))
            };

            drop(held);
            waiter.join().unwrap();
        });
    }

    #[test]
    fn every_waiting_connection_resumes_when_credit_returns() {
        loom::model(|| {
            let credit = Credit::new(2);
            let first = block_on(credit.acquire());
            let second = block_on(credit.acquire());
            let waiters: Vec<_> = (0..2)
                .map(|_| {
                    let credit = credit.clone();

                    thread::spawn(move || drop(block_on(credit.acquire())))
                })
                .collect();

            drop(first);
            drop(second);

            for waiter in waiters {
                waiter.join().unwrap();
            }
        });
    }

    #[test]
    fn a_cancelled_waiter_does_not_strand_the_next_one() {
        loom::model(|| {
            let credit = Credit::new(1);
            let held = block_on(credit.acquire());
            let cancelled = {
                let credit = credit.clone();

                thread::spawn(move || {
                    let mut acquire = credit.acquire();
                    let mut context = Context::from_waker(Waker::noop());

                    // Either wait in the queue and give up, or take the credit and return it.
                    drop(Pin::new(&mut acquire).poll(&mut context));
                })
            };
            let waiter = {
                let credit = credit.clone();

                thread::spawn(move || drop(block_on(credit.acquire())))
            };

            drop(held);
            cancelled.join().unwrap();
            waiter.join().unwrap();
        });
    }

    #[test]
    fn credit_never_exceeds_the_limit() {
        loom::model(|| {
            let credit = Credit::new(1);
            let workers: Vec<_> = (0..2)
                .map(|_| {
                    let credit = credit.clone();

                    thread::spawn(move || {
                        let guard = block_on(credit.acquire());

                        assert_eq!(credit.state.load(Ordering::SeqCst) & !WAITERS, 1);
                        drop(guard);
                    })
                })
                .collect();

            for worker in workers {
                worker.join().unwrap();
            }

            assert_eq!(credit.state.load(Ordering::SeqCst), 0);
        });
    }
}
