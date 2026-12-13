// META: {"runtimes":["tuki"]}
import { serve } from 'tuki:http';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('native HTTP preserves response Content-Length on a persistent connection', async () => {
    const body = new TextEncoder().encode('Hello World');
    const server = serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
            return new Response(body, {
                headers: { 'Content-Type': 'text/plain', 'Content-Length': '11' },
            });
        },
    });
    const client = await httpConnection(server.port);
    try {
        for (let index = 0; index < 20; index++) {
            const response = await client.request('/' + index);
            equal(response.status, 200);
            equal(response.headers['content-type'], 'text/plain');
            equal(response.headers['content-length'], '11');
            equal(response.headers['transfer-encoding'], undefined);
            equal(response.body.toString(), 'Hello World');
        }
    } finally {
        await client.close();
        await server.stop(true);
    }
});

test('native HTTP rejects malformed response lengths before sending headers', async () => {
    const server = serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
            return new Response('text', { headers: { 'Content-Length': '+4' } });
        },
    });
    const client = await httpConnection(server.port);
    try {
        equal((await client.request()).status, 500);
    } finally {
        await client.close();
        await server.stop(true);
    }
});
