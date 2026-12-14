import { createServer, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('destroying a server response without an error closes its socket', async () => {
    const socket = new Socket();
    const response = new ServerResponse({
        method: 'GET',
        httpVersion: '1.1',
        headers: {},
        socket,
    });
    response.assignSocket?.(socket);
    const closed = once(response, 'close');

    response.destroy();
    await closed;

    equal(socket.destroyed, true);
});

test('end infers the byte length of a complete unsent response', async () => {
    const inputs = [
        ['hello', undefined, 'hello'],
        ['\u{1f600}', 'utf8', '\u{1f600}'],
        ['e9', 'hex', '\u00e9'],
        [Buffer.from('_hello_').subarray(1, 6), undefined, 'hello'],
    ];
    let index = 0;
    const server = createServer((request, response) => {
        const [body, encoding] = inputs[index++];
        response.end(body, encoding);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = await httpConnection(server.address().port);

    try {
        for (const [body, encoding] of inputs) {
            const expected = Buffer.isBuffer(body) ? body : Buffer.from(body, encoding);
            const response = await client.request();

            equal(response.headers['content-length'], String(expected.length));
            equal(response.headers['transfer-encoding'], undefined);
            equal(response.body.toString('hex'), expected.toString('hex'));
        }
    } finally {
        await client.close();
        await new Promise((resolve) => server.close(resolve));
    }
});
