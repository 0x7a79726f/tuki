// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
} from '../../harness/mod.mjs';

test('pipeTo never writes synchronously from enqueue', async () => {
    let controller;
    let writes = 0;
    const done = new ReadableStream(
        {
            start(value) {
                controller = value;
            },
        },
        { highWaterMark: 0 },
    ).pipeTo(
        new WritableStream({
            write() {
                writes++;
            },
        }),
    );

    await Promise.resolve();
    controller.enqueue('chunk');
    equal(writes, 0);
    controller.close();
    await done;
    equal(writes, 1);
});

test('pipeTo respects destination backpressure', async () => {
    let pulls = 0;
    let releaseWrite;
    const source = new ReadableStream(
        {
            pull(controller) {
                pulls++;
                controller.enqueue(pulls);

                if (pulls === 5) {
                    controller.close();
                }
            },
        },
        { highWaterMark: 0 },
    );
    const written = [];
    const destination = new WritableStream(
        {
            write(chunk) {
                written.push(chunk);

                return new Promise((resolve) => {
                    releaseWrite = resolve;
                });
            },
        },
        { highWaterMark: 1 },
    );
    const piping = source.pipeTo(destination);

    for (let turn = 0; turn < 10; turn++) {
        await Promise.resolve();
    }

    // One chunk is being written and one waits in the destination queue.
    assertEquals(written, [1]);
    equal(pulls <= 3, true);

    while (written.length < 5) {
        releaseWrite();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }

    releaseWrite();
    await piping;
    assertEquals(written, [1, 2, 3, 4, 5]);
});

test('aborting a pipe cancels the source and aborts the destination with the reason', async () => {
    const reason = new Error('stop');
    const events = [];
    const controller = new AbortController();
    const piping = new ReadableStream({
        cancel(value) {
            events.push(['cancel', value]);
        },
    }).pipeTo(
        new WritableStream({
            abort(value) {
                events.push(['abort', value]);
            },
        }),
        { signal: controller.signal },
    );

    // Both underlying start algorithms finish first, so the actions run in spec order.
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(reason);

    equal(await assertRejects(piping), reason);
    assertEquals(events, [
        ['abort', reason],
        ['cancel', reason],
    ]);
});

test('errors propagate forward and backward unless prevented', async () => {
    const forward = new Error('forward');
    let aborted;
    const erroredSource = new ReadableStream({
        start(controller) {
            controller.error(forward);
        },
    });

    equal(
        await assertRejects(
            erroredSource.pipeTo(
                new WritableStream({
                    abort(reason) {
                        aborted = reason;
                    },
                }),
            ),
        ),
        forward,
    );
    equal(aborted, forward);

    const backward = new Error('backward');
    let cancelled = false;
    const destination = new WritableStream({
        start(controller) {
            controller.error(backward);
        },
    });
    const source = new ReadableStream({
        cancel() {
            cancelled = true;
        },
    });

    equal(await assertRejects(source.pipeTo(destination, { preventCancel: true })), backward);
    equal(cancelled, false);
    equal(source.locked, false);
});

test('pipeThrough returns the readable side and locks both ends', async () => {
    const source = new ReadableStream({
        start(controller) {
            controller.enqueue('a');
            controller.close();
        },
    });
    const transform = new TransformStream({
        transform(chunk, controller) {
            controller.enqueue(chunk.toUpperCase());
        },
    });
    const readable = source.pipeThrough(transform);

    equal(readable, transform.readable);
    equal(source.locked, true);
    equal(transform.writable.locked, true);

    const reader = readable.getReader();

    assertEquals(await reader.read(), { value: 'A', done: false });
    assertEquals(await reader.read(), { value: undefined, done: true });
});
