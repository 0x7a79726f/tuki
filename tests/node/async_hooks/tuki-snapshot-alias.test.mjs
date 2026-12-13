// META: {"runtimes":["tuki"]}
import { AsyncLocalStorage } from 'node:async_hooks';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('the Tuki instance snapshot alias captures the current synchronous scope', () => {
    const storage = new AsyncLocalStorage();
    const captured = storage.run(7, () => storage.snapshot());
    equal(
        captured(() => storage.getStore()),
        7,
    );
    equal(storage.getStore(), undefined);
});
