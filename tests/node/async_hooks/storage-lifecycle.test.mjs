import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('default values, explicit undefined stores and exit scopes are distinct', () => {
    const storage = new AsyncLocalStorage({ defaultValue: 'default', name: 123 });
    equal(storage.name, '123');
    equal(storage.getStore(), 'default');
    equal(
        storage.run(undefined, () => storage.getStore()),
        undefined,
    );
    equal(
        storage.exit(() => storage.getStore()),
        undefined,
    );
    equal(storage.getStore(), 'default');
    for (const options of [null, false, 0, 'options', []]) {
        assertThrows(() => new AsyncLocalStorage(options), { code: 'ERR_INVALID_ARG_TYPE' });
    }
    assertThrows(() => new AsyncLocalStorage({ name: Symbol('name') }), { name: 'TypeError' });
});

test('run restores its store and retains changes to other storage instances', () => {
    const first = new AsyncLocalStorage();
    const second = new AsyncLocalStorage();
    first.run('first', () => second.enterWith('second'));
    equal(first.getStore(), undefined);
    equal(second.getStore(), 'second');
    assertThrows(
        () =>
            first.run('first', () => {
                second.enterWith('changed');
                throw new Error('marker');
            }),
        { message: 'marker' },
    );
    equal(first.getStore(), undefined);
    equal(second.getStore(), 'changed');
    first.run('first', () => second.disable());
    equal(second.getStore(), undefined);
});

test('disable invalidates the current shared frame and preserves older captures', () => {
    const storage = new AsyncLocalStorage();
    const older = storage.run('older', () => AsyncLocalStorage.snapshot());
    storage.run('current', () => {
        const current = AsyncLocalStorage.snapshot();
        storage.disable();
        equal(storage.getStore(), undefined);
        equal(
            current(() => storage.getStore()),
            undefined,
        );
        equal(
            older(() => storage.getStore()),
            'older',
        );
    });
    equal(storage.getStore(), undefined);
});

test('disable is visible to reactions that captured the same frame', async () => {
    const storage = new AsyncLocalStorage();
    let complete;
    const pending = new Promise((resolve) => {
        complete = resolve;
    });
    const reaction = storage.run('current', () => {
        const result = pending.then(() => storage.getStore());
        storage.disable();
        return result;
    });
    complete();
    equal(await reaction, undefined);
});

test('scope callbacks and bound callbacks preserve receiver arguments and arity', () => {
    const storage = new AsyncLocalStorage();
    const receiver = { label: 'receiver' };
    equal(
        storage.run(1, function () {
            return this;
        }),
        null,
    );
    const resource = storage.run('resource', () => new AsyncResource('test'));
    const fn = function (first, second) {
        return [this, first, second, storage.getStore()];
    };
    const bound = resource.bind(fn);
    equal(bound.length, 2);
    const result = bound.call(receiver, 'a', 'b');
    equal(result[0], receiver);
    equal(result[1], 'a');
    equal(result[2], 'b');
    equal(result[3], 'resource');
    equal(resource.bind(fn, null)()[0], null);
});

test('interval callbacks retain registration context across callback mutations', async () => {
    const storage = new AsyncLocalStorage();
    const seen = [];
    await new Promise((resolve) =>
        storage.run('interval', () => {
            const timer = setInterval(() => {
                seen.push(storage.getStore());
                storage.enterWith('changed');
                if (seen.length === 2) {
                    clearInterval(timer);
                    resolve();
                }
            }, 1);
        }),
    );
    equal(seen.join(','), 'interval,interval');
    equal(storage.getStore(), undefined);
});
