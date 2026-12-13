import cluster from 'node:cluster';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('cluster forwards advanced serialization options to workers', async () => {
    cluster.setupPrimary({
        exec: fileURLToPath(new URL('./fixtures/advanced.mjs', import.meta.url)),
        args: [],
        execArgv: [],
        serialization: 'advanced',
    });
    const worker = cluster.fork();
    const exited = once(worker, 'exit');
    try {
        await once(worker, 'online');
        const value = { big: 42n };
        value.self = value;
        const received = once(worker, 'message');
        worker.send(value);
        const [copy] = await received;
        equal(copy.big, 42n);
        equal(copy.self, copy);
        worker.disconnect();
        equal((await exited)[0], 0);
    } finally {
        if (!worker.isDead()) worker.kill();
    }
});
