import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { Socket } from 'node:net';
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

test('HTTP/1 keeps concurrent persistent sockets alive across response writes', async () => {
    let connections = 0;
    const server = createServer((request, response) => {
        response.writeHead(200, { 'Content-Length': '2' });
        equal(response.headersSent, true);
        if (request.url === '/flush') response.flushHeaders();
        response.end('ok');
    });
    server.on('connection', () => connections++);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const clients = [];
    try {
        await Promise.all(
            Array.from({ length: 32 }, async () => {
                const client = await httpConnection(server.address().port);
                clients.push(client);
                for (let i = 0; i < 30; i++) {
                    const result = await client.request(i % 2 ? '/flush' : '/');
                    equal(result.status, 200);
                    equal(result.body.toString(), 'ok');
                    assert(result.headers.date);
                }
            }),
        );
        equal(connections, 32);
    } finally {
        await Promise.all(clients.map((client) => client.close()));
        await new Promise((resolve) => server.close(resolve));
    }
});

test('HTTP server remains usable if an accepted socket rejects TCP_NODELAY', async () => {
    const original = Socket.prototype.setNoDelay;
    const server = createServer((request, response) => {
        response.writeHead(200, { 'Content-Length': '2' });
        response.end('ok');
    });
    const clients = [];
    let rejected = 0;
    try {
        Socket.prototype.setNoDelay = function (enabled) {
            if (this.server === server && rejected++ === 0) {
                const error = new Error('setsockopt EINVAL');
                error.syscall = 'setsockopt';
                error.code = 'EINVAL';
                throw error;
            }
            return original.call(this, enabled);
        };
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        for (let i = 0; i < 2; i++) {
            const client = await httpConnection(server.address().port);
            clients.push(client);
            equal((await client.request()).body.toString(), 'ok');
        }
    } finally {
        Socket.prototype.setNoDelay = original;
        await Promise.all(clients.map((client) => client.close()));
        if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
});
