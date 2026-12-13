// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import dc from 'node:diagnostics_channel';
import tracing from 'node:trace_events';
import workers from 'node:worker_threads';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
test('optional compatibility modules remain inert', async () => {
    equal(require('diagnostics_channel'), dc);
    equal(require('trace_events'), tracing);
    equal(require('worker_threads'), workers);
    const ch = dc.channel('test');
    equal(ch, dc.channel('test'));
    let calls = 0;
    ch.subscribe(() => calls++);
    ch.publish({});
    equal(ch.hasSubscribers, false);
    equal(calls, 0);
    equal(
        dc.tracingChannel('test').traceSync((x) => x + 1, {}, null, 2),
        3,
    );
    equal(await dc.tracingChannel('test').tracePromise(async () => 42), 42);
    const t = tracing.createTracing({ categories: ['node'] });
    t.enable();
    equal(t.enabled, false);
    equal(tracing.getEnabledCategories(), undefined);
    equal(workers.isMainThread, true);
    equal(workers.parentPort, null);
    const worker = new workers.Worker('not-a-real-file.js');
    worker.postMessage('ignored');
    equal(await worker.terminate(), 0);
    const { port1, port2 } = new workers.MessageChannel();
    port1.postMessage('ignored');
    equal(workers.receiveMessageOnPort(port2), undefined);
});
