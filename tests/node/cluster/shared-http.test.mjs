import cluster from 'node:cluster';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test, assertStrictEquals as equal, assert } from '../../harness/mod.mjs';

test('workers share an ephemeral HTTP port and the surviving worker keeps serving', async () => {
    if (process.platform !== 'linux' && process.platform !== 'darwin') return;
    cluster.setupPrimary({
        exec: fileURLToPath(new URL('./fixtures/shared-http.mjs', import.meta.url)),
        args: [],
        execArgv: [],
    });
    const first = cluster.fork();
    const second = cluster.fork();
    const firstExit = once(first, 'exit');
    const secondExit = once(second, 'exit');
    const firstListening = once(first, 'listening');
    const secondListening = once(second, 'listening');
    try {
        const [[a], [b]] = await Promise.all([firstListening, secondListening]);
        assert(a.port > 0);
        equal(a.port, b.port);
        const url = 'http://127.0.0.1:' + a.port;
        const response = await fetch(url);
        const id = await response.text();
        assert(id === String(first.id) || id === String(second.id));
        first.disconnect();
        equal((await firstExit)[0], 0);
        equal(await (await fetch(url)).text(), String(second.id));
        second.disconnect();
        equal((await secondExit)[0], 0);
    } finally {
        if (!first.isDead()) first.kill();
        if (!second.isDead()) second.kill();
    }
});
