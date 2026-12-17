import { Readable } from 'node:stream';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function nextImmediate() {
    return new Promise((resolve) => setImmediate(resolve));
}

test('a flowing readable emits data during push once reading has started', async () => {
    const order = [];
    const readable = new Readable({ read() {} });

    readable.on('data', (chunk) => order.push(`data ${chunk}`));
    readable.push('a');
    order.push('pushed a');
    await nextImmediate();

    readable.push('b');
    order.push('pushed b');
    await nextImmediate();

    equal(order.join(), 'pushed a,data a,data b,pushed b');
});
