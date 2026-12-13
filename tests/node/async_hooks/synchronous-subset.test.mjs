// META: {"runtimes":["tuki"]}
import { AsyncLocalStorage } from 'node:async_hooks';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('explicitly does not propagate to promise continuations', async () => {
    const als = new AsyncLocalStorage();
    await als.run(42, async () => {
        equal(als.getStore(), 42);
        await Promise.resolve();
        equal(als.getStore(), undefined);
    });
    equal(als.getStore(), undefined);
});

test('the Tuki instance snapshot alias captures the current synchronous scope', () => {
    const storage = new AsyncLocalStorage();
    const captured = storage.run(7, () => storage.snapshot());
    equal(
        captured(() => storage.getStore()),
        7,
    );
    equal(storage.getStore(), undefined);
});
