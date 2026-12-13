import { AsyncLocalStorage } from 'node:async_hooks';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('promise combinators preserve their awaiting and thenable contexts', async () => {
    const storage = new AsyncLocalStorage();
    await Promise.all(
        ['first', 'second'].map((label) =>
            storage.run(label, async () => {
                const thenable = {
                    then(resolve) {
                        equal(storage.getStore(), label);
                        queueMicrotask(() => resolve(label));
                    },
                };

                equal((await Promise.all([thenable]))[0], label);
                equal(storage.getStore(), label);
                equal(await Promise.race([thenable]), label);
                equal(storage.getStore(), label);
                equal(await Promise.any([Promise.reject('ignored'), thenable]), label);
                equal(storage.getStore(), label);
                equal((await Promise.allSettled([thenable]))[0].value, label);
                equal(storage.getStore(), label);
            }),
        ),
    );
    equal(storage.getStore(), undefined);
});

test('a throwing thenable getter settles under the reaction context', async () => {
    const storage = new AsyncLocalStorage();
    let resolve;
    const pending = new Promise((complete) => {
        resolve = complete;
    });
    const reaction = storage.run('reaction', () =>
        pending
            .then(() => {
                storage.enterWith('changed');
                return {
                    get then() {
                        equal(storage.getStore(), 'changed');
                        throw new Error('getter');
                    },
                };
            })
            .catch((error) => {
                equal(storage.getStore(), 'reaction');
                equal(error.message, 'getter');
                return 'caught';
            }),
    );

    storage.run('resolver', resolve);
    equal(await reaction, 'caught');
    equal(storage.getStore(), undefined);
});

test('context maps use captured intrinsics after prototypes are modified', () => {
    const storage = new AsyncLocalStorage();
    const entries = ['get', 'has', 'set', 'delete', 'entries'];
    const originals = entries.map((name) => Map.prototype[name]);
    const apply = Reflect.apply;
    const unexpected = () => {
        throw new Error('Modified intrinsic was called');
    };

    try {
        for (const name of entries) Map.prototype[name] = unexpected;
        Reflect.apply = unexpected;
        storage.run('store', () => {
            equal(storage.getStore(), 'store');
            const snapshot = AsyncLocalStorage.snapshot();
            storage.enterWith('changed');
            equal(
                snapshot(() => storage.getStore()),
                'store',
            );
            storage.disable();
            equal(storage.getStore(), undefined);
        });
        equal(storage.getStore(), undefined);
    } finally {
        for (let index = 0; index < entries.length; index++) {
            Map.prototype[entries[index]] = originals[index];
        }
        Reflect.apply = apply;
    }
});
