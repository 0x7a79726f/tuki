import hooks, { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import bare from 'async_hooks';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('run and exit restore nested synchronous scopes', () => {
    equal(hooks, bare);
    equal(hooks.AsyncLocalStorage, AsyncLocalStorage);
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    equal(a.getStore(), undefined);
    equal(
        a.run('a', () =>
            b.run('b', () => {
                equal(a.getStore(), 'a');
                equal(b.getStore(), 'b');
                a.exit(() => {
                    equal(a.getStore(), undefined);
                    equal(b.getStore(), 'b');
                });
                assertThrows(
                    () =>
                        a.run('nested', () => {
                            throw new Error('marker');
                        }),
                    Error,
                );
                equal(a.getStore(), 'a');
                return 42;
            }),
        ),
        42,
    );
    equal(a.getStore(), undefined);
    equal(b.getStore(), undefined);
});

test('bind and snapshot restore all captured stores and preserve results', () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    const [bound, snapshot] = a.run(1, () =>
        b.run(2, () => [
            AsyncLocalStorage.bind(function (n) {
                return this.x + n + a.getStore() + b.getStore();
            }),
            AsyncLocalStorage.snapshot(),
        ]),
    );
    a.run(9, () => {
        equal(bound.call({ x: 4 }, 5), 12);
        equal(
            snapshot(() => a.getStore() + b.getStore()),
            3,
        );
        equal(a.getStore(), 9);
        equal(b.getStore(), undefined);
    });
});

test('propagates to promise continuations', async () => {
    const als = new AsyncLocalStorage();
    await als.run(42, async () => {
        equal(als.getStore(), 42);
        await Promise.resolve();
        equal(als.getStore(), 42);
    });
    equal(als.getStore(), undefined);
});

test('pending promise reactions capture registration context, not resolution context', async () => {
    const als = new AsyncLocalStorage();
    let resolve;
    const shared = new Promise((r) => {
        resolve = r;
    });
    const a = als.run('a', () => shared.then(() => als.getStore()));
    const b = als.run('b', async () => {
        await shared;
        return als.getStore();
    });
    const empty = shared.then(() => als.getStore());
    als.run('resolver', () => resolve());
    const values = await Promise.all([a, b, empty]);
    equal(values[0], 'a');
    equal(values[1], 'b');
    equal(values[2], undefined);
    equal(als.getStore(), undefined);
});

test('concurrent timers, microtasks, ticks and awaits keep independent contexts', async () => {
    const als = new AsyncLocalStorage();
    await Promise.all(
        ['a', 'b'].map((label) =>
            als.run(label, async () => {
                await new Promise((resolve) =>
                    queueMicrotask(() => {
                        equal(als.getStore(), label);
                        resolve();
                    }),
                );
                await new Promise((resolve) =>
                    process.nextTick(() => {
                        equal(als.getStore(), label);
                        resolve();
                    }),
                );
                await new Promise((resolve) =>
                    setTimeout(
                        () => {
                            equal(als.getStore(), label);
                            resolve();
                        },
                        label === 'a' ? 5 : 1,
                    ),
                );
                equal(als.getStore(), label);
                try {
                    await Promise.reject(new Error('marker'));
                } catch {
                    equal(als.getStore(), label);
                }
                await {
                    then(resolve) {
                        equal(als.getStore(), label);
                        resolve();
                    },
                };
                equal(als.getStore(), label);
            }),
        ),
    );
    equal(als.getStore(), undefined);
});

test('enterWith, disable and AsyncResource scope', async () => {
    const als = new AsyncLocalStorage();
    const resource = als.run('resource', () => new AsyncResource('test'));
    await als.run('outer', async () => {
        als.enterWith('entered');
        equal(als.getStore(), 'entered');
        equal(
            resource.runInAsyncScope(() => als.getStore()),
            'resource',
        );
        equal(resource.bind(() => als.getStore())(), 'resource');
        equal(als.getStore(), 'entered');
        await Promise.resolve();
        equal(als.getStore(), 'entered');
        als.disable();
        equal(als.getStore(), undefined);
        equal(
            resource.runInAsyncScope(() => als.getStore()),
            'resource',
        );
        als.run('new', () => equal(als.getStore(), 'new'));
    });
    equal(als.getStore(), undefined);
});

test('reaction result thenables retain context through promise settlement', async () => {
    const als = new AsyncLocalStorage();
    let resolve;
    const pending = new Promise((r) => {
        resolve = r;
    });
    const result = als.run('registration', () =>
        pending.then(() => {
            equal(als.getStore(), 'registration');
            als.enterWith('changed');
            return {
                then(resolve) {
                    resolve(als.getStore());
                },
            };
        }),
    );
    als.run('resolution', resolve);
    equal(await result, 'changed');
    equal(als.getStore(), undefined);
});

test('native file operations preserve the awaiting context', async () => {
    const { readFile } = await import('node:fs/promises');
    const als = new AsyncLocalStorage();
    await Promise.all(
        [1, 2].map((value) =>
            als.run(value, async () => {
                const data = await readFile(new URL(import.meta.url));
                equal(data.length > 0, true);
                equal(als.getStore(), value);
            }),
        ),
    );
    equal(als.getStore(), undefined);
});

test('async generators, finally and nested stores propagate', async () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    async function* values() {
        await Promise.resolve();
        yield [a.getStore(), b.getStore()];
        await Promise.resolve();
        yield [a.getStore(), b.getStore()];
    }
    await a.run('a', () =>
        b.run('b', async () => {
            for await (const [x, y] of values()) {
                equal(x, 'a');
                equal(y, 'b');
            }
            await Promise.resolve().finally(() => {
                equal(a.getStore(), 'a');
                equal(b.getStore(), 'b');
            });
        }),
    );
    equal(a.getStore(), undefined);
    equal(b.getStore(), undefined);
});
