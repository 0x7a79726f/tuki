# tuki-timers

Timer globals and Node-compatible timer modules.

## API

`setTimeout`, `setInterval`, `setImmediate` and their corresponding clear functions; `node:timers` and `node:timers/promises`.

## Integration

Runtime extension name: `timers`. No required extensions.

Included by the standard runtime through its `timers` Cargo feature. Embedders using the minimal core builder must register `tuki_timers::init()` and all required dependencies (including transitive ones).

Native operations delegate scheduling and cancellation to core. The TypeScript wrappers validate callbacks and normalize delays. Timer functions return lightweight Timeout and Immediate objects with `ref()`, `unref()`, and `hasRef()`. Reference changes update the core scheduler. Timers are referenced by default; unreferenced timers run only while other work keeps the runtime alive. Timeout handles coerce to their numeric ID, and Immediate handles also support numeric coercion. Clear functions accept handles, numeric IDs and strings. Promise timers accept `{ ref: false }`. Timeout.refresh() restarts the original delay without changing the numeric handle or reference preference. Completed timeouts can be reactivated; explicitly cleared timers cannot. Pending refreshes preserve the captured async context, while a reactivated timeout captures the current context. Timer callbacks receive the global object as their receiver; disposal and some Node-specific timer behavior are unsupported.

```js
import { setTimeout as sleep } from 'node:timers/promises';

await sleep(100);
```

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
