// META: {"runtimes":["tuki"]}
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('the Tuki instance snapshot alias captures the current synchronous scope', () => {
    const storage = new AsyncLocalStorage();
    const captured = storage.run(7, () => storage.snapshot());
    equal(
        captured(() => storage.getStore()),
        7,
    );
    equal(storage.getStore(), undefined);
});

test('AsyncResource rejects unsupported lifecycle options', () => {
    for (const options of [{}, { triggerAsyncId: 1 }, { requireManualDestroy: true }, 1]) {
        assertThrows(() => new AsyncResource('test', options), { code: 'ERR_NOT_IMPLEMENTED' });
    }
});
