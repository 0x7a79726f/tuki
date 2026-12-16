import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function cloneError(operation) {
    try {
        operation();
    } catch (error) {
        return error;
    }

    throw new Error('Expected a DataCloneError');
}

function nextMessage(port) {
    return new Promise((resolve) => {
        port.onmessage = (event) => resolve(event.data);
    });
}

test('a transferred port is replaced by a new port on the same channel', async () => {
    const { port1, port2 } = new MessageChannel();

    port1.postMessage('sent before the transfer');
    const copy = structuredClone({ port: port2, again: port2 }, { transfer: [port2] });

    assert(copy.port instanceof MessagePort);
    assert(copy.port !== port2);
    equal(copy.again, copy.port);
    equal(await nextMessage(copy.port), 'sent before the transfer');

    const reply = nextMessage(port1);
    copy.port.postMessage('sent after the transfer');
    equal(await reply, 'sent after the transfer');

    port1.close();
    copy.port.close();
});

test('the original port is detached after a transfer', () => {
    const { port1, port2 } = new MessageChannel();

    structuredClone(null, { transfer: [port2] });

    equal(cloneError(() => structuredClone(0, { transfer: [port2] })).name, 'DataCloneError');
    port1.close();
});

test('a port in the value must be listed in the transfer list', () => {
    const { port1, port2 } = new MessageChannel();

    equal(cloneError(() => structuredClone(port1)).name, 'DataCloneError');
    equal(
        cloneError(() => structuredClone(0, { transfer: [port1, port1] })).name,
        'DataCloneError',
    );

    // A failed clone leaves the port usable.
    structuredClone(null, { transfer: [port1] });
    port2.close();
});

test('ports and buffers transfer together in transfer list order', () => {
    const { port1, port2 } = new MessageChannel();
    const buffer = new ArrayBuffer(4);

    const [copiedBuffer, copiedPort] = structuredClone([buffer, port1], {
        transfer: [port1, buffer],
    });

    equal(buffer.byteLength, 0);
    equal(copiedBuffer.byteLength, 4);
    assert(copiedPort instanceof MessagePort);
    copiedPort.close();
    port2.close();
});
