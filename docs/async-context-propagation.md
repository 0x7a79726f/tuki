# Async context propagation

## Objective

Replace synchronous-only AsyncLocalStorage with Node-compatible propagation across JavaScript and host asynchronous boundaries. Keep full async_hooks lifecycle instrumentation out of this change.

## Engine integration

Use LibJS VM host_make_job_callback, host_call_job_callback and host_enqueue_promise_job hooks. Capture registration context in JobCallback.custom_data and restore it during invocation. Account for both await paths: perform_then and direct promise job enqueue. Enqueue context alone is insufficient for reactions registered under different contexts on the same pending promise. Verify hook ordering against the pinned LibJS revision and expose missing hooks through libjs-sys before enabling propagation.

## Runtime implementation

- runtime/host.rs: store current context in HostState; trace active and retained JS context references during GC. Use shared immutable context mappings so capture and restore are O(1). Restore previous context with a scoped guard on every exit, including exceptions.
- runtime/event_loop.rs: capture context at registration of timers, nextTick, microtasks and native async operations; carry it through queued jobs and completion records; restore on the JS thread before invoking callbacks. Do not send JS handles to worker threads.
- src/ops/async_context.rs: provide internal context capture, install and restore operations; keep them inaccessible to application code except through trusted runtime modules.
- src/js/core/async_context.ts: implement shared context mapping helpers; use copy-on-write when changing individual storage entries.
- extensions/node/js/async_hooks.ts: replace synchronous storage with the shared context implementation. Implement AsyncLocalStorage run, enterWith, exit, getStore, disable, bind and snapshot and AsyncResource runInAsyncScope/bind. Check the targeted Node version for constructor options and resource IDs; do not advertise unsupported lifecycle hooks.

## Acceptance tests

- Promise reactions registered under distinct stores on one pending promise, resolved under a third store.
- Await fulfilled and pending promises, thenables, rejection and finally, nested async functions, async generators.
- Multiple independent ALS instances, nested run, enterWith, exit, disable, bind and snapshot, AsyncResource invocation and exception restoration.
- Timers, intervals, nextTick, queueMicrotask, fs and fetch; concurrent requests with distinct stores and no cross-request leakage.
- Force GC while callbacks are pending; check retained references are released after completion or cancellation.
- Compare observable behavior against Node; test default and jitless execution. Run existing runtime and npm smoke tests.

## Delivery

The pinned Ladybird Rust API already exports the required job callback hooks and foreign cell slots; no libjs-sys dependency change is required. The initial implementation uses traced host frames and job callback data, plus an outer engine-job scope that preserves the reaction context through result settlement. Regression tests cover the principal boundaries. Build, Node parity, JIT/jitless, GC and full runtime validation remain required before claiming compatibility.
