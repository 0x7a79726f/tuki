// META: {"runtimes":["tuki"]}
import { serve } from 'tuki:http';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function urlServer() {
    return serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
            return new Response(request.url);
        },
    });
}

async function requestURL(client, path, host) {
    const response = await client.request(path, { headers: { Host: host } });
    equal(response.status, 200);
    return response.body.toString();
}

test('native HTTP request URLs follow the Host header of each request', async () => {
    const server = urlServer();
    const client = await httpConnection(server.port);
    try {
        equal(await requestURL(client, '/a?b=c', 'example.com'), 'http://example.com/a?b=c');
        equal(await requestURL(client, '/a?b=c', 'EXAMPLE.com:80'), 'http://example.com/a?b=c');
        equal(await requestURL(client, '/x', 'example.com:8080'), 'http://example.com:8080/x');
        equal(await requestURL(client, '/x', '0x7f.1'), 'http://127.0.0.1/x');
        equal(await requestURL(client, '/x', 'example.com'), 'http://example.com/x');
    } finally {
        await client.close();
        await server.stop(true);
    }
});

test('native HTTP request URLs normalize paths on a persistent connection', async () => {
    const server = urlServer();
    const client = await httpConnection(server.port);
    try {
        const cases = [
            ['/plain/path.txt?q=1%202', 'http://example.com/plain/path.txt?q=1%202'],
            ['/a/./b/../c', 'http://example.com/a/c'],
            ['/a/%2e%2E/b', 'http://example.com/b'],
            ["/q?it's", 'http://example.com/q?it%27s'],
            ['/a{b}', 'http://example.com/a%7Bb%7D'],
            ['/again', 'http://example.com/again'],
        ];
        for (const [path, expected] of cases) {
            equal(await requestURL(client, path, 'example.com'), expected);
        }
    } finally {
        await client.close();
        await server.stop(true);
    }
});

test('native HTTP rejects request targets with credentials after a cached origin', async () => {
    const server = urlServer();
    const client = await httpConnection(server.port);
    try {
        equal(await requestURL(client, '/', 'example.com'), 'http://example.com/');
        const response = await client.request('/', { headers: { Host: 'user@example.com' } });
        equal(response.status, 400);
    } finally {
        await client.close();
        await server.stop(true);
    }
});
