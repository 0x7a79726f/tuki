// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
} from '../../harness/mod.mjs';

test('abort before start completes still lets a later cancel fulfill', async () => {
    const reason = new Error('abort');
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    const abort = writer.abort(reason);
    const cancel = stream.readable.cancel(new Error('cancel'));

    equal(await abort, undefined);
    equal(await cancel, undefined);
    equal(await assertRejects(writer.closed), reason);
});

test('controller.error() right after readable.cancel() errors the writable', async () => {
    const reason = new Error('error');
    let controller;
    const stream = new TransformStream({
        start(value) {
            controller = value;
        },
    });
    const cancel = stream.readable.cancel(new Error('ignored'));

    controller.error(reason);

    equal(await cancel, undefined);
    equal(await assertRejects(stream.writable.getWriter().closed), reason);
});

test('terminate() right after readable.cancel() errors the writable with a TypeError', async () => {
    let controller;
    const stream = new TransformStream({
        start(value) {
            controller = value;
        },
    });
    const cancel = stream.readable.cancel('reason');

    controller.terminate();

    equal(await cancel, undefined);
    await assertRejects(stream.writable.getWriter().closed, TypeError);
});

test('transformer.cancel runs once whichever side finishes first', async () => {
    const calls = [];
    const stream = new TransformStream({
        cancel(reason) {
            calls.push(reason);
        },
        flush() {
            calls.push('flush');
        },
    });

    await Promise.all([stream.readable.cancel('first'), stream.writable.abort('second')]);
    assertEquals(calls, ['first']);
});

test('flush may enqueue before the readable closes', async () => {
    const stream = new TransformStream({
        transform(chunk, controller) {
            controller.enqueue(chunk * 2);
        },
        flush(controller) {
            controller.enqueue('end');
        },
    });
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    writer.write(1);
    writer.close();

    assertEquals(await reader.read(), { value: 2, done: false });
    assertEquals(await reader.read(), { value: 'end', done: false });
    assertEquals(await reader.read(), { value: undefined, done: true });
});
