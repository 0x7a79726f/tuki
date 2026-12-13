import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';

const als = new AsyncLocalStorage();
const extra = new AsyncLocalStorage();

const emitter = new EventEmitter();
const pending = [];
const seen = new Set();

const count = 100;

emitter.setMaxListeners(0);

for (let id = 0; id < count; id++) {
    als.run(id, () =>
        extra.run(`extra:${id}`, () => {
            const resource = new AsyncResource('Listener');
            const snapshot = AsyncLocalStorage.snapshot();

            const check = () => {
                assert.equal(als.getStore(), id);
                assert.equal(extra.getStore(), `extra:${id}`);
            };

            const bound = AsyncLocalStorage.bind(async function (value) {
                assert.equal(this, emitter);

                check();

                await Promise.resolve();
                check();

                assert.equal(value, 'payload');
                assert.equal(seen.has(id), false);

                seen.add(id);
            });

            emitter.on(
                'data',
                resource.bind(function (value) {
                    assert.equal(this, emitter);

                    check();

                    pending.push(bound.call(this, value));

                    resource.emitDestroy();
                }),
            );

            emitter.on('snapshot', () => {
                // Ordinary listeners execute in the emitting context.
                assert.equal(als.getStore(), 'emitter');
                assert.equal(extra.getStore(), undefined);

                pending.push(
                    snapshot(async () => {
                        check();

                        await new Promise((resolve) => setTimeout(resolve, id % 5));

                        check();
                    }),
                );

                // Invoking the snapshot must not alter the caller.
                assert.equal(als.getStore(), 'emitter');
            });
        }),
    );
}

als.run('emitter', () => {
    emitter.emit('data', 'payload');
    emitter.emit('snapshot');

    assert.equal(als.getStore(), 'emitter');
    assert.equal(extra.getStore(), undefined);
});

await Promise.all(pending);

assert.equal(seen.size, count);
assert.equal(als.getStore(), undefined);
assert.equal(extra.getStore(), undefined);

console.log('PASS: EventEmitter, bind and snapshot');
