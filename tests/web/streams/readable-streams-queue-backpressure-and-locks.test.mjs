// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('pull runs until the queue reaches the high water mark', async () => {
    let pulls = 0;
    let controller;
    const stream = new ReadableStream(
        {
            start(value) {
                controller = value;
            },
            pull(value) {
                pulls++;
                value.enqueue(pulls);
            },
        },
        { highWaterMark: 2 },
    );

    await Promise.resolve();
    await Promise.resolve();

    equal(pulls, 2);
    equal(controller.desiredSize, 0);

    const reader = stream.getReader();

    assertEquals(await reader.read(), { value: 1, done: false });

    await Promise.resolve();

    equal(pulls, 3);
    equal(controller.desiredSize, 0);
});

test('size functions control desiredSize and errors from size error the stream', async () => {
    let controller;
    const stream = new ReadableStream(
        {
            start(value) {
                controller = value;
            },
        },
        {
            highWaterMark: 10,
            size(chunk) {
                if (chunk === 'bad') {
                    throw new RangeError('bad size');
                }

                return chunk.length;
            },
        },
    );

    controller.enqueue('abcd');
    equal(controller.desiredSize, 6);

    assertThrows(() => controller.enqueue('bad'), RangeError);
    await assertRejects(stream.getReader().closed, RangeError);
});

test('locks block other readers until release, and release rejects pending reads', async () => {
    const stream = new ReadableStream();
    const reader = stream.getReader();

    equal(stream.locked, true);
    assertThrows(() => stream.getReader(), TypeError);
    await assertRejects(stream.cancel(), TypeError);

    const pending = reader.read();

    reader.releaseLock();

    await assertRejects(pending, TypeError);
    await assertRejects(reader.closed, TypeError);
    equal(stream.locked, false);
    stream.getReader().releaseLock();
});

test('cancel drops queued chunks, calls the source once, and closes readers', async () => {
    const reasons = [];
    let controller;
    const stream = new ReadableStream({
        start(value) {
            controller = value;
            value.enqueue('queued');
        },
        cancel(reason) {
            reasons.push(reason);
        },
    });
    const reader = stream.getReader();

    equal(await reader.cancel('first'), undefined);
    equal(await reader.cancel('second'), undefined);
    assertEquals(reasons, ['first']);
    assertEquals(await reader.read(), { value: undefined, done: true });
    assertThrows(() => controller.enqueue('late'), TypeError);
});

test('read requests settle in order with queued and later chunks', async () => {
    let controller;
    const stream = new ReadableStream({
        start(value) {
            controller = value;
        },
    });
    const reader = stream.getReader();
    const first = reader.read();
    const second = reader.read();
    const order = [];

    first.then(() => order.push('first'));
    second.then(() => order.push('second'));
    controller.enqueue('a');
    controller.enqueue('b');
    controller.close();

    assertEquals(await first, { value: 'a', done: false });
    assertEquals(await second, { value: 'b', done: false });
    assertEquals(await reader.read(), { value: undefined, done: true });
    assertEquals(order, ['first', 'second']);
});

test('tee delivers every chunk to both branches and cancels the source after both cancel', async () => {
    let cancelReason;
    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue('a');
            controller.enqueue('b');
        },
        cancel(reason) {
            cancelReason = reason;
        },
    });
    const [left, right] = stream.tee();
    const leftReader = left.getReader();
    const rightReader = right.getReader();

    assertEquals(await leftReader.read(), { value: 'a', done: false });
    assertEquals(await rightReader.read(), { value: 'a', done: false });

    const leftCancel = leftReader.cancel('left');

    equal(cancelReason, undefined);
    assertEquals(await rightReader.read(), { value: 'b', done: false });

    await Promise.all([leftCancel, rightReader.cancel('right')]);
    assertEquals(cancelReason, ['left', 'right']);
});
