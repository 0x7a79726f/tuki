// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { readFile } from 'node:fs/promises';

test('next tick keeps the runtime alive and orders against host callbacks', async () => {
    const order = [];

    setImmediate(() => {
        order.push('immediate');
        Promise.resolve().then(() => order.push('immediate-promise'));
        process.nextTick(() => order.push('immediate-tick'));
    });

    await readFile(import.meta.filename);

    order.push('native');
    process.nextTick(() => order.push('native-tick'));
    Promise.resolve().then(() => order.push('native-promise'));

    await new Promise((resolve) => setTimeout(resolve, 5));

    equal(
        order.join(','),
        'immediate,immediate-tick,immediate-promise,native,native-promise,native-tick',
    );
});
