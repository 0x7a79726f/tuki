// META: {"runtimes":["tuki"]}
// Node 24 keeps the lock held when a callback throws synchronously.
import { test, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

test('callback failure releases the lock and invalid options reject', async () => {
    const locks = navigator.locks;
    await assertRejects(
        () =>
            locks.request('failure', () => {
                throw new Error('marker');
            }),
        { message: 'marker' },
    );
    equal(await locks.request('failure', () => 3), 3);
    await assertRejects(() => locks.request('-reserved', () => {}), { name: 'NotSupportedError' });
    await assertRejects(() => locks.request('x', { steal: true, mode: 'shared' }, () => {}), {
        name: 'NotSupportedError',
    });
});
