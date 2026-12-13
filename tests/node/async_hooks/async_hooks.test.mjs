import hooks, { AsyncLocalStorage } from 'node:async_hooks';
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
