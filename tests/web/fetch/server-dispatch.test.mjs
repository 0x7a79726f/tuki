// META: {"runtimes":["tuki"]}
import { Server, serve } from 'tuki:http';
import http2 from 'node:http2';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { Buffer } from 'node:buffer';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function request(client, path) {
    return new Promise((resolve, reject) => {
        const stream = client.request({ ':path': path });
        const chunks = [];
        stream.on('response', (headers) => equal(headers[':status'], 200));
        stream.on('data', (chunk) => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks).toString()));
        stream.on('error', reject);
        stream.end();
    });
}

function blockFor(milliseconds) {
    const end = Date.now() + milliseconds;
    while (Date.now() < end);
}

test('native HTTP delivers every exchange when more wait than the connection limit', async () => {
    let first = true;
    const server = new Server({
        version: 2,
        hostname: '127.0.0.1',
        port: 0,
        maxConnections: 1,
        async fetch(request) {
            if (first) {
                // Keep the runtime busy so the other streams wait for delivery credit.
                first = false;
                blockFor(50);
            }
            await new Promise((resolve) => setTimeout(resolve, 1));
            return new Response(new URL(request.url).pathname);
        },
    }).listen();
    const client = http2.connect(server.url.href);

    try {
        await once(client, 'connect');
        const paths = Array.from({ length: 40 }, (_, index) => `/stream-${index}`);
        const bodies = await Promise.all(paths.map((path) => request(client, path)));

        equal(bodies.join(','), paths.join(','));
    } finally {
        const closed = once(client, 'close');
        client.close();
        await closed;
        await server.stop(true);
    }
});

test('native HTTP handlers run in the context of serve() and cannot change it for later requests', async () => {
    const storage = new AsyncLocalStorage();
    const server = storage.run('listen', () =>
        serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch(request) {
                const store = storage.getStore();
                if (new URL(request.url).pathname === '/enter') storage.enterWith('handler');
                return new Response(store);
            },
        }),
    );
    const client = await httpConnection(server.port);

    try {
        for (const path of ['/enter', '/after', '/enter', '/after']) {
            const response = await client.request(path);

            equal(response.body.toString(), 'listen');
        }
    } finally {
        await client.close();
        await server.stop(true);
    }
});
