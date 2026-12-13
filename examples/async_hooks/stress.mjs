import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';

const als = new AsyncLocalStorage();
const trace = new AsyncLocalStorage();

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let release;

const gate = als.run(
    'creator',
    () =>
        new Promise((resolve) => {
            release = resolve;
        }),
);

const jobs = Array.from({ length: 200 }, (_, id) => {
    const store = { id };
    const tag = Symbol(`trace:${id}`);

    return als.run(store, () =>
        trace.run(tag, async () => {
            const check = () => {
                assert.equal(als.getStore(), store);
                assert.equal(trace.getStore(), tag);
            };

            check();

            await gate;
            check();

            await gate.then(() => check());
            check();

            const child = { parent: store };

            const result = await Promise.all([
                als.run(child, async () => {
                    await delay(id % 7);

                    assert.equal(als.getStore(), child);
                    assert.equal(trace.getStore(), tag);

                    return child;
                }),

                (async () => {
                    await delay((200 - id) % 7);
                    check();

                    await new Promise((resolve) => {
                        queueMicrotask(() => {
                            check();
                            resolve();
                        });
                    });

                    check();
                    return store;
                })(),
            ]);

            check();

            assert.equal(result[0], child);
            assert.equal(result[1], store);
        }),
    );
});

assert.equal(als.getStore(), undefined);
assert.equal(trace.getStore(), undefined);

als.run('resolver', () => {
    release();
    assert.equal(als.getStore(), 'resolver');
});

await Promise.all(jobs);

assert.equal(als.getStore(), undefined);
assert.equal(trace.getStore(), undefined);

console.log('PASS: shared promise and nested contexts');
