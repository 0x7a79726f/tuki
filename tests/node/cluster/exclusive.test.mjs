// META: {"runtimes":["tuki"]}
import cluster from 'node:cluster';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test, assertStrictEquals as equal, assert } from '../../harness/mod.mjs';

test('cluster disconnect closes exclusive TCP listeners', async () => {
    cluster.setupPrimary({
        exec: fileURLToPath(new URL('./fixtures/exclusive.mjs', import.meta.url)),
        args: [],
        execArgv: [],
    });
    const worker = cluster.fork();
    const exited = once(worker, 'exit');
    try {
        const [port] = await once(worker, 'message');
        assert(port > 0);
        worker.disconnect();
        equal((await exited)[0], 0);
        equal(worker.exitedAfterDisconnect, true);
    } finally {
        if (!worker.isDead()) worker.kill();
    }
});
