// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('BYOB reads transfer the view buffer and fill it in place', async () => {
    const stream = new ReadableStream({
        type: 'bytes',
        pull(controller) {
            const request = controller.byobRequest;

            request.view[0] = 7;
            request.view[1] = 8;
            request.respond(2);
        },
    });
    const reader = stream.getReader({ mode: 'byob' });
    const buffer = new ArrayBuffer(4);
    const result = await reader.read(new Uint8Array(buffer, 1, 3));

    equal(buffer.byteLength, 0);
    equal(result.done, false);
    equal(result.value.byteOffset, 1);
    equal(result.value.buffer.byteLength, 4);
    assertEquals([...result.value], [7, 8]);
});

test('min reads wait until enough elements arrive', async () => {
    let controller;
    const stream = new ReadableStream({
        type: 'bytes',
        start(value) {
            controller = value;
        },
    });
    const reader = stream.getReader({ mode: 'byob' });
    const read = reader.read(new Uint16Array(3), { min: 2 });
    let settled = false;

    read.then(() => {
        settled = true;
    });
    controller.enqueue(new Uint8Array([1, 0, 2]));
    await Promise.resolve();
    await Promise.resolve();
    equal(settled, false);

    controller.enqueue(new Uint8Array([0, 3]));

    const result = await read;

    assertEquals([...result.value], [1, 2]);
    assertEquals([...(await reader.read(new Uint8Array(4))).value], [3]);
});

test('enqueue detaches the chunk buffer and rejects detached or empty views', async () => {
    let controller;
    const stream = new ReadableStream({
        type: 'bytes',
        start(value) {
            controller = value;
        },
    });
    const chunk = new Uint8Array([1, 2, 3]);

    controller.enqueue(chunk);
    equal(chunk.byteLength, 0);
    assertThrows(() => controller.enqueue(chunk), TypeError);
    assertThrows(() => controller.enqueue(new Uint8Array(0)), TypeError);

    const reader = stream.getReader({ mode: 'byob' });

    await assertRejects(reader.read(new Uint8Array(0)), TypeError);
    await assertRejects(reader.read(new Uint8Array(2), { min: 3 }), RangeError);
    assertEquals([...(await reader.read(new Uint8Array(8))).value], [1, 2, 3]);
});

test('closing with a partial element errors the stream', async () => {
    let controller;
    const stream = new ReadableStream({
        type: 'bytes',
        start(value) {
            controller = value;
        },
    });
    const reader = stream.getReader({ mode: 'byob' });
    const read = reader.read(new Uint16Array(1));

    controller.enqueue(new Uint8Array([1]));
    assertThrows(() => controller.close(), TypeError);
    await assertRejects(read, TypeError);
});

test('respondWithNewView requires the request offset and buffer length', async () => {
    const stream = new ReadableStream({
        type: 'bytes',
        autoAllocateChunkSize: 4,
        pull(controller) {
            const view = controller.byobRequest.view;

            assertThrows(
                () => controller.byobRequest.respondWithNewView(new Uint8Array(8)),
                RangeError,
            );
            assertThrows(
                () =>
                    controller.byobRequest.respondWithNewView(
                        new Uint8Array(new ArrayBuffer(4), 1, 1),
                    ),
                RangeError,
            );
            view[0] = 9;
            controller.byobRequest.respondWithNewView(
                new Uint8Array(view.buffer, view.byteOffset, 1),
            );
        },
    });
    const result = await stream.getReader().read();

    assertEquals([...result.value], [9]);
});
