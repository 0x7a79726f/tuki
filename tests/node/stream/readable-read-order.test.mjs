import { Readable } from 'node:stream';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

// Each expected order was recorded from Node 24.

function nextImmediate() {
    return new Promise((resolve) => setImmediate(resolve));
}

async function immediates(count) {
    for (let index = 0; index < count; index++) await nextImmediate();
}

test('a paused stream reads ahead to its high-water mark after a push', async () => {
    const order = [];
    let reads = 0;
    const readable = new Readable({
        highWaterMark: 4,
        read() {
            reads++;
            order.push(`read ${reads} length ${this.readableLength}`);
            if (reads < 8) this.push('x');
        },
    });

    readable.push('a');
    order.push('pushed a');
    await nextImmediate();
    order.push(`length ${readable.readableLength}`);

    equal(order.join(), 'pushed a,read 1 length 1,read 2 length 2,read 3 length 3,length 4');
});

test('a flowing stream calls _read before emitting the chunk it returns', async () => {
    const order = [];
    let index = 0;
    const readable = new Readable({
        read() {
            order.push(`read ${index}`);
            this.push(String(index++));
            if (index > 3) this.push(null);
        },
    });

    readable.on('data', (chunk) => order.push(`data ${chunk}`));
    readable.on('end', () => order.push('end'));
    await immediates(2);

    equal(order.join(), 'read 0,read 1,data 0,read 2,data 1,read 3,data 2,data 3,end');
});

test('a chunk pushed inside _read waits for the next read ahead', async () => {
    const order = [];
    let reads = 0;
    const readable = new Readable({
        read() {
            reads++;
            order.push(`read ${reads}`);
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

    equal(
        order.join(),
        'read 1,data outside,pushed outside,read 2,pushed inside,read 3,data inside',
    );
});

test('asynchronous pushes alternate with _read calls', async () => {
    const order = [];
    let index = 0;
    const readable = new Readable({
        read() {
            order.push(`read ${index}`);
            setImmediate(() => this.push(index < 3 ? String(index++) : null));
        },
    });

    readable.on('data', (chunk) => order.push(`data ${chunk}`));
    readable.on('end', () => order.push('end'));
    await immediates(10);

    equal(order.join(), 'read 0,data 0,read 1,data 1,read 2,data 2,read 3,end');
});

test('readable events coalesce data that is buffered before the listener runs', async () => {
    const order = [];
    let index = 0;
    const readable = new Readable({
        highWaterMark: 2,
        read() {
            order.push(`read ${index}`);
            this.push(index < 4 ? String(index++) : null);
        },
    });

    readable.on('readable', () => {
        order.push('readable');
        let chunk;
        while ((chunk = readable.read()) !== null) order.push(`got ${chunk}`);
    });
    readable.on('end', () => order.push('end'));
    await immediates(5);

    equal(
        order.join(),
        'read 0,readable,read 1,got 01,read 2,got 2,read 3,got 3,read 4,' +
            'readable,readable,readable,readable,end',
    );
});

test('an object mode stream keeps one object buffered while flowing', async () => {
    const order = [];
    let index = 0;
    const readable = new Readable({
        objectMode: true,
        highWaterMark: 2,
        read() {
            order.push(`read ${index} length ${this.readableLength}`);
            this.push(index < 5 ? index++ : null);
        },
    });

    await nextImmediate();
    order.push(`length ${readable.readableLength}`);
    readable.on('data', (value) => order.push(`data ${value}`));
    readable.on('end', () => order.push('end'));
    await immediates(5);

    equal(
        order.join(),
        'length 0,read 0 length 0,read 1 length 1,data 0,read 2 length 1,data 1,' +
            'read 3 length 1,data 2,read 4 length 1,data 3,read 5 length 1,data 4,end',
    );
});

test('pausing inside a data listener keeps the chunks that were read ahead', async () => {
    const order = [];
    let index = 0;
    const readable = new Readable({
        read() {
            order.push(`read ${index}`);
            this.push(index < 4 ? String(index++) : null);
        },
    });

    readable.on('data', (chunk) => {
        order.push(`data ${chunk}`);
        if (chunk === '1') {
            readable.pause();
            setImmediate(() => {
                order.push('resume');
                readable.resume();
            });
        }
    });
    readable.on('end', () => order.push('end'));
    await immediates(6);

    equal(order.join(), 'read 0,read 1,data 0,read 2,data 1,read 3,data 2,read 4,data 3,end');
});

test('pushes from outside _read are emitted during push once the stream flows', async () => {
    const order = [];
    let reads = 0;
    const readable = new Readable({
        read() {
            reads++;
            order.push(`read ${reads}`);
        },
    });

    readable.on('data', (chunk) => order.push(`data ${chunk}`));
    readable.push('a');
    readable.push('b');
    order.push('pushed ab');
    await nextImmediate();
    readable.push('c');
    order.push('pushed c');
    readable.push('d');
    order.push('pushed d');
    await nextImmediate();

    equal(order.join(), 'pushed ab,read 1,data a,data b,data c,pushed c,data d,pushed d,read 2');
});
