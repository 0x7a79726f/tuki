import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';

const als = new AsyncLocalStorage();

await Promise.all(
    Array.from({ length: 100 }, (_, id) =>
        als.run(id, async () => {
            await Promise.resolve();
            assert.equal(als.getStore(), id);

            await new Promise((resolve) => {
                setTimeout(resolve, Math.random() * 20);
            });

            assert.equal(als.getStore(), id);

            await 42;
            assert.equal(als.getStore(), id);
        }),
    ),
);

assert.equal(als.getStore(), undefined);
