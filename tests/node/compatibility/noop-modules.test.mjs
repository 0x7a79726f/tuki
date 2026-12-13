// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import workers from 'node:worker_threads';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

test('worker threads compatibility module remains inert', async () => {
    equal(require('worker_threads'), workers);
    equal(workers.isMainThread, true);
    equal(workers.parentPort, null);
    const worker = new workers.Worker('not-a-real-file.js');
    worker.postMessage('ignored');
    equal(await worker.terminate(), 0);
    const { port1, port2 } = new workers.MessageChannel();
    port1.postMessage('ignored');
    equal(workers.receiveMessageOnPort(port2), undefined);
});
