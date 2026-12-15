import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('a socket whose readable side is never consumed still ends and closes', async () => {
    const serverEvents = [];
    const serverClosed = Promise.withResolvers();
    const server = createServer((socket) => {
        socket.on('end', () => serverEvents.push('end'));
        socket.on('close', () => {
            serverEvents.push('close');
            serverClosed.resolve();
        });
        socket.end('ready');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
        const client = connect(server.address().port, '127.0.0.1');
        client.resume();
        await once(client, 'close');
        await serverClosed.promise;

        equal(serverEvents.join(), 'end,close');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
