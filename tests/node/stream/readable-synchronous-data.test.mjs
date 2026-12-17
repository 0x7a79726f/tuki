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

test('a push from inside read is queued instead of emitted during push', async () => {
    const order = [];
    let reads = 0;
    const readable = new Readable({
        read() {
            reads++;
            if (reads === 2) {
                this.push('inside');
                order.push('pushed inside');
            }
        },
    });

    readable.on('data', (chunk) => order.push(`data ${chunk}`));
    await nextImmediate();
    readable.push('outside');
    order.push('pushed outside');
    await nextImmediate();

    equal(order.slice(0, 3).join(), 'data outside,pushed outside,pushed inside');
    equal(order.indexOf('data inside') > order.indexOf('pushed inside'), true);
});
