import http from 'node:http';
import http2 from 'node:http2';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { test } from '../../harness/mod.mjs';

test('HTTP/1.1 binary echo and raw socket upgrade', async () => {
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            res.setHeader('x-test', 'yes');
            res.end(Buffer.concat(chunks));
        });
    });
    server.on('upgrade', (req, socket, head) => {
        assert.equal(req.url, '/upgrade');
        socket.end(
            'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\nhello',
        );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        const result = await new Promise((resolve, reject) => {
            const req = http.request(base + '/echo', { method: 'POST', agent: false }, (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () =>
                    resolve([
                        res.statusCode,
                        res.headers['x-test'],
                        Buffer.concat(chunks).toString('hex'),
                    ]),
                );
                res.on('error', reject);
            });
            req.on('error', reject);
            req.write(Buffer.from([0, 127]));
            req.end(Buffer.from([128, 255]));
        });
        assert.deepEqual(result, [200, 'yes', '007f80ff']);
        const upgrade = http.get(base + '/upgrade', {
            agent: false,
            headers: { Connection: 'Upgrade', Upgrade: 'echo' },
        });
        const [response, socket, head] = await once(upgrade, 'upgrade');
        assert.equal(response.statusCode, 101);
        const chunks = [head];
        socket.on('data', (chunk) => chunks.push(chunk));
        const ended = once(socket, 'end');
        socket.end();
        await ended;
        assert.equal(Buffer.concat(chunks).toString(), 'hello');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('HTTP/2 multiplexes concurrent requests on one client session', async () => {
    const server = http2.createServer();
    server.on('stream', (stream, headers) => {
        stream.respond({ ':status': 200, 'content-type': 'text/plain' });
        stream.end(headers[':path']);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = http2.connect('http://127.0.0.1:' + server.address().port);
    try {
        await once(client, 'connect');
        const result = await Promise.all(
            Array.from(
                { length: 8 },
                (_, i) =>
                    new Promise((resolve, reject) => {
                        const req = client.request({ ':path': '/' + i });
                        const chunks = [];
                        req.on('response', (headers) => {
                            assert.equal(headers[':status'], 200);
                            assert.equal(headers['content-type'], 'text/plain');
                        });
                        req.on('data', (chunk) => chunks.push(chunk));
                        req.on('end', () => resolve(Buffer.concat(chunks).toString()));
                        req.on('error', reject);
                        req.end();
                    }),
            ),
        );
        assert.deepEqual(
            result,
            Array.from({ length: 8 }, (_, i) => '/' + i),
        );
    } finally {
        const closed = once(client, 'close');
        client.close();
        await closed;
        await new Promise((resolve) => server.close(resolve));
    }
});
