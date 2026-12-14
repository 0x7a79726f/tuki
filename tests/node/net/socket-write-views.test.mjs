import { createServer, connect } from 'node:net';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('TCP writes respect view offsets and preserve partial-write byte order', async () => {
    const server = createServer((socket) => {
        socket.on('data', (chunk) => socket.write(chunk));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = connect(server.address().port, '127.0.0.1');
    const parts = [];
    client.on('data', (chunk) => parts.push(chunk));
    const ended = once(client, 'end');
    const backing = Buffer.alloc(1024 * 1024 + 4, 0xa5);
    const data = backing.subarray(2, backing.length - 2);
    data[0] = 0;
    data[data.length - 1] = 255;

    try {
        await once(client, 'connect');
        client.end(data);
        await ended;

        const result = Buffer.concat(parts);
        equal(result.length, data.length);
        equal(result.equals(data), true);
        equal(backing[0], 0xa5);
        equal(backing[backing.length - 1], 0xa5);
    } finally {
        client.destroy();
        await new Promise((resolve) => server.close(resolve));
    }
});
