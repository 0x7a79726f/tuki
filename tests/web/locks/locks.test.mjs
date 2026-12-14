import { test, assertStrictEquals as equal, assertRejects, assert } from '../../harness/mod.mjs';

test('exclusive locks serialize requests, return values and expose snapshots', async () => {
    const locks = navigator.locks;
    equal(locks, navigator.locks);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const first = locks.request('queue', async (lock) => {
        equal(lock.name, 'queue');
        equal(lock.mode, 'exclusive');
        entered.resolve();
        await release.promise;
        return 42;
    });
    await entered.promise;
    const second = locks.request('queue', () => 7);
    const snapshot = await locks.query();
    equal(snapshot.held.filter((x) => x.name === 'queue').length, 1);
    equal(snapshot.pending.filter((x) => x.name === 'queue').length, 1);
    equal(await locks.request('queue', { ifAvailable: true }, (lock) => lock), null);
    release.resolve();
    equal(await first, 42);
    equal(await second, 7);
    equal((await locks.query()).held.filter((x) => x.name === 'queue').length, 0);
});

test('shared holders coexist and queued exclusive requests prevent barging', async () => {
    const locks = navigator.locks;
    const release = Promise.withResolvers();
    const a = Promise.withResolvers();
    const b = Promise.withResolvers();
    const first = locks.request('shared', { mode: 'shared' }, async () => {
        a.resolve();
        await release.promise;
    });
    const second = locks.request('shared', { mode: 'shared' }, async () => {
        b.resolve();
        await release.promise;
    });
    await Promise.all([a.promise, b.promise]);
    const order = [];
    const writer = locks.request('shared', () => order.push('writer'));
    const reader = locks.request('shared', { mode: 'shared' }, () => order.push('reader'));
    equal(
        await locks.request('shared', { mode: 'shared', ifAvailable: true }, (lock) => lock),
        null,
    );
    release.resolve();
    await Promise.all([first, second, writer, reader]);
    equal(order.join(','), 'writer,reader');
});

test('abort cancels a queued request and stealing rejects the displaced holder', async () => {
    const locks = navigator.locks;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const held = locks.request('abort', async () => {
        entered.resolve();
        await release.promise;
    });
    const displaced = held.then(
        () => undefined,
        (error) => error,
    );
    await entered.promise;
    const controller = new AbortController();
    const queued = locks.request('abort', { signal: controller.signal }, () => {
        throw new Error('unexpected grant');
    });
    const cancelled = queued.then(
        () => undefined,
        (error) => error,
    );
    controller.abort();
    equal((await cancelled).name, 'AbortError');
    equal(await locks.request('abort', { steal: true }, () => 9), 9);
    equal((await displaced).name, 'AbortError');
    release.resolve();
    await Promise.resolve();
    assert(!(await locks.query()).held.some((x) => x.name === 'abort'));
});

test('callback failure releases the lock and invalid options reject', async () => {
    const locks = navigator.locks;
    await assertRejects(
        () =>
            locks.request('failure', () => {
                throw new Error('marker');
            }),
        { message: 'marker' },
    );
    equal(await locks.request('failure', () => 3), 3);
    await assertRejects(() => locks.request('-reserved', () => {}), { name: 'NotSupportedError' });
    await assertRejects(() => locks.request('x', { steal: true, mode: 'shared' }, () => {}), {
        name: 'NotSupportedError',
    });
});
