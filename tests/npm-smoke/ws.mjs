import WebSocket, { WebSocketServer } from 'ws';
import assert from 'node:assert/strict';
import { once } from 'node:events';

const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    perMessageDeflate: true,
});

wss.on('connection', (socket, request) => {
    console.log('[server] Client connected:', request.url);

    socket.on('message', (data, isBinary) => {
        console.log('[server] Received:', {
            binary: isBinary,
            length: data.length,
        });

        socket.send(data, { binary: isBinary });
    });

    socket.on('ping', () => console.log('[server] Ping received'));
    socket.on('close', () => console.log('[server] Client closed'));
    socket.on('error', console.error);
});

await once(wss, 'listening');

const { port } = wss.address();

console.log('[server] Listening on', port);

const ws = new WebSocket(`ws://127.0.0.1:${port}/test`, {
    perMessageDeflate: true,
});

ws.on('error', console.error);

try {
    await once(ws, 'open');

    console.log('[client] Connected');
    console.log('[client] Extensions:', ws.extensions);

    // Text frames
    {
        const pending = once(ws, 'message');
        ws.send('Hello from Tuki!');

        const [data, isBinary] = await pending;

        assert.equal(isBinary, false);
        assert.equal(data.toString(), 'Hello from Tuki!');

        console.log('[PASS] Text frames');
    }

    // Binary frames
    {
        const expected = Buffer.from([0, 127, 128, 255]);
        const pending = once(ws, 'message');

        ws.send(expected);

        const [data, isBinary] = await pending;

        assert.equal(isBinary, true);
        assert.ok(Buffer.isBuffer(data));
        assert.ok(expected.equals(data));

        console.log('[PASS] Binary frames:', data);
    }

    // Ping/pong
    {
        const pending = once(ws, 'pong');

        ws.ping('heartbeat');

        const [data] = await pending;

        assert.equal(data.toString(), 'heartbeat');

        console.log('[PASS] Ping/pong');
    }

    // Fragmented messages
    {
        const pending = once(ws, 'message');

        ws.send('Hello ', { fin: false });
        ws.send('Tuki!', { fin: true });

        const [data] = await pending;

        assert.equal(data.toString(), 'Hello Tuki!');

        console.log('[PASS] Fragmented messages');
    }

    // Compression and large payloads
    {
        const expected = 'Hello from Tuki! '.repeat(65536);
        const pending = once(ws, 'message');

        ws.send(expected, { compress: true });

        const [data] = await pending;

        assert.equal(data.toString(), expected);

        console.log('[PASS] Large payload:', data.length, 'bytes');
    }

    // Multiple consecutive messages
    {
        const received = [];

        const done = new Promise((resolve) => {
            function onMessage(data) {
                received.push(data.toString());

                if (received.length === 100) {
                    ws.off('message', onMessage);
                    resolve();
                }
            }

            ws.on('message', onMessage);
        });

        for (let i = 0; i < 100; i++) {
            ws.send(String(i));
        }

        await done;

        assert.deepEqual(
            received,
            Array.from({ length: 100 }, (_, i) => String(i)),
        );

        console.log('[PASS] Message ordering');
    }

    // Graceful close handshake
    {
        const pending = once(ws, 'close');

        ws.close(1000, 'Completed');

        const [code, reason] = await pending;

        assert.equal(code, 1000);
        assert.equal(reason.toString(), 'Completed');

        console.log('[PASS] Close handshake');
    }

    console.log('All WebSocket tests passed.');
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    ws.terminate();

    for (const client of wss.clients) {
        client.terminate();
    }

    await new Promise((resolve) => wss.close(resolve));
}
