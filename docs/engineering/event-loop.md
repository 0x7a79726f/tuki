# Event loop

## Event loop

The event loop must:

- Drain pending microtasks after initial module evaluation and between host callbacks.
- Support top-level await involving native asynchronous operations.
- Remain alive while referenced host operations are pending.
- Terminate when no referenced work remains.
- Detect unresolved top-level await when no remaining work can resolve it.
- Ignore stale completion messages from cancelled operations.
- Release retained callbacks and promise handlers before destroying the LibJS VM.

Do not hold a `Ctx`, a JavaScript value, or a mutable state borrow across a Rust await point.

Do not hold a `RefCell` borrow while invoking JavaScript. JavaScript callbacks may re-enter native operations.

Do not add unconditional Tokio yields, sleeps, or polling loops to the scheduler. Use cooperative scheduling and bounded batches where appropriate.

Preserve microtask checkpoints when batching host tasks.

Recurring timers must not generate an unbounded backlog of completion messages while JavaScript execution is blocked.

Native producers with many results, such as socket reads and server requests, use event sources (`ops::spawn_source`) rather than a promise and a Tokio task per result. The completion queue is unbounded, so a producer must limit how many of its events can wait there, for example with read credit or a counter released when the event is converted.

Changes to scheduling behavior require correctness tests and benchmarks.
