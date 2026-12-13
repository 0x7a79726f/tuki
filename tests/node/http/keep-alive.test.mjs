import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { httpConnection } from '../../harness/http.mjs';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

for (const binary of [false, true]) {
    test(`HTTP/1 reuses connections for ${binary ? 'Buffer' : 'string'} responses`, async () => {
        let connections = 0;
        let requests = 0;
        const body = binary ? Buffer.from('__Hello World__').subarray(2, 13) : 'Hello World';
        const headers = { 'Content-Type': 'text/plain', 'Content-Length': '11' };
        const server = createServer((request, response) => {
            requests++;
            response.writeHead(200, headers);
            response.end(body);
        });
        server.on('connection', () => connections++);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const client = await httpConnection(server.address().port);
        try {
            for (let index = 0; index < 100; index++) {
                const response = await client.request('/' + index);
                equal(response.status, 200);
                equal(response.headers['content-type'], 'text/plain');
                equal(response.headers['content-length'], '11');
                equal(response.headers['transfer-encoding'], undefined);
                equal(response.body.toString(), 'Hello World');
                assert(response.headers.connection?.toLowerCase() !== 'close');
            }
            equal(connections, 1);
            equal(requests, 100);
        } finally {
            await client.close();
            await new Promise((resolve) => server.close(resolve));
        }
    });
}

test('HTTP/1 drains unread request bodies before reusing the socket', async () => {
    const server = createServer((request, response) => {
        response.writeHead(200, { 'Content-Length': '2' });
        response.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = await httpConnection(server.address().port);
    try {
        const first = await client.request('/', {
            method: 'POST',
            headers: { 'Content-Length': '6' },
            body: 'upload',
        });
        equal(first.body.toString(), 'ok');
        equal((await client.request('/next')).body.toString(), 'ok');
    } finally {
        await client.close();
        await new Promise((resolve) => server.close(resolve));
    }
});

test('HTTP/1 server close releases idle persistent connections', async () => {
    const server = createServer((request, response) => {
        response.writeHead(200, { 'Content-Length': '2' });
        response.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = await httpConnection(server.address().port);
    try {
        equal((await client.request()).body.toString(), 'ok');
        await new Promise((resolve) => server.close(resolve));
        equal(server.listening, false);
    } finally {
        await client.close();
    }
});
