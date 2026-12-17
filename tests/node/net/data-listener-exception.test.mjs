import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import process from 'node:process';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('an exception from a socket data listener is reported as uncaught', async () => {
    const server = createServer((socket) => socket.end('hello'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const failure = new Error('data listener failed');
    const reported = new Promise((resolve) => {
        process.once('uncaughtException', (error, origin) => resolve([error, origin]));
    });
    const socket = connect(server.address().port, '127.0.0.1');

    socket.on('data', () => {
        throw failure;
    });

    try {
        const [error, origin] = await reported;

        equal(error, failure);
        equal(origin, 'uncaughtException');
    } finally {
        socket.destroy();
        server.close();
    }
});
