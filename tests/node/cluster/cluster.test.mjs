import cluster, { Worker, isPrimary, isWorker, setupMaster, setupPrimary } from 'node:cluster';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';

const fixture = (name) => fileURLToPath(new URL('./fixtures/' + name, import.meta.url));

test('primary creates workers, forwards messages and disconnects cleanly', async () => {
    equal(createRequire(import.meta.url)('cluster'), cluster);
    equal(cluster.isPrimary, true);
    equal(isPrimary, true);
    equal(isWorker, false);
    equal(cluster.isMaster, true);
    equal(setupMaster, setupPrimary);
    cluster.setupPrimary({ exec: fixture('worker.mjs'), args: [], execArgv: [] });
    const first = cluster.fork({ CLUSTER_TEST_VALUE: 'first' });
    const second = cluster.fork({ CLUSTER_TEST_VALUE: 'second' });
    const firstExit = once(first, 'exit');
    const secondExit = once(second, 'exit');
    try {
        equal(first instanceof Worker, true);
        equal(cluster.workers[first.id], first);
        equal(first.id !== second.id, true);
        await Promise.all([once(first, 'online'), once(second, 'online')]);
        const a = once(first, 'message');
        const b = once(second, 'message');
        first.send('a');
        second.send('b');
        assertEquals((await a)[0], {
            message: 'a',
            id: first.id,
            isWorker: true,
            isPrimary: false,
            env: 'first',
            hiddenId: true,
            sameProcess: true,
        });
        equal((await b)[0].env, 'second');
        await new Promise((resolve) => cluster.disconnect(resolve));
        equal((await firstExit)[0], 0);
        equal((await secondExit)[0], 0);
        equal(first.exitedAfterDisconnect, true);
        equal(first.isDead(), true);
        equal(first.isConnected(), false);
        equal(cluster.workers[first.id], undefined);
        equal(cluster.workers[second.id], undefined);
    } finally {
        if (!first.isDead()) first.kill();
        if (!second.isDead()) second.kill();
    }
});

test('worker-initiated disconnect is reported to the primary', async () => {
    cluster.setupPrimary({ exec: fixture('worker.mjs'), args: [], execArgv: [] });
    const child = cluster.fork();
    const exited = once(child, 'exit');
    const disconnected = once(child, 'disconnect');
    try {
        await once(child, 'online');
        child.send('disconnect');
        await disconnected;
        equal((await exited)[0], 0);
        equal(child.exitedAfterDisconnect, true);
        equal(cluster.workers[child.id], undefined);
    } finally {
        if (!child.isDead()) child.kill();
    }
});

test('worker entrypoints need not import cluster', async () => {
    cluster.setupPrimary({ exec: fixture('no-import.mjs'), args: [], execArgv: [] });
    const child = cluster.fork();
    const exited = once(child, 'exit');
    try {
        await once(child, 'online');
        const reply = once(child, 'message');
        child.send('hello');
        equal((await reply)[0], 'hello');
        child.disconnect();
        equal((await exited)[0], 0);
    } finally {
        if (!child.isDead()) child.kill();
    }
});

test('disconnect with no workers invokes its callback asynchronously', async () => {
    let sync = true;
    const done = new Promise((resolve) => {
        cluster.disconnect(() => {
            equal(sync, false);
            resolve();
        });
    });
    sync = false;
    await done;
});
