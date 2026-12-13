# tuki-timers

Timer globals and Node-compatible timer modules.

## API

`setTimeout`, `setInterval`, `setImmediate` and their corresponding clear functions; `node:timers` and `node:timers/promises`.

## Integration

Runtime extension name: `timers`. No required extensions.

Included by the standard runtime through its `timers` Cargo feature. Embedders using the minimal core builder must register `tuki_timers::init()` and all required dependencies (including transitive ones).

Native operations delegate scheduling and cancellation to core. The TypeScript wrappers validate callbacks and normalize delays. Timer handles are numeric IDs, not full Node.js Timeout or Immediate objects.

```js
import { setTimeout as sleep } from 'node:timers/promises';

await sleep(100);
```

See [runtime extensions](../../apps/website/content/docs/extensions.mdx).
