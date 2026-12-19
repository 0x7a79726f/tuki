// META: {"runtimes":["tuki"]}
import { serve } from 'tuki:http';
import { assert, assertStrictEquals as equal, assertThrows, test } from '../../harness/mod.mjs';

const once = (target, name) =>
    new Promise((resolve) => target.addEventListener(name, resolve, { once: true }));

function localServer(fetch, ws) {
    return serve({ hostname: '127.0.0.1', port: 0, fetch, ws });
}

test('WebSocket upgrades HTTP requests, echoes text and binary, negotiates a protocol, and closes', async () => {
    const seen = [];
    let serverClose;
    const closed = new Promise((resolve) => {
        serverClose = resolve;
    });
    const server = localServer(
        (request, server) => {
            // Reading the headers must not consume the native upgrade metadata.
            request.headers.get('upgrade');
            if (
                server.upgrade(request, {
                    data: { path: new URL(request.url).pathname },
                    headers: { 'Sec-WebSocket-Protocol': 'echo' },
                })
            ) {
                equal(server.upgrade(request), false);
                return;
            }
            return new Response('ordinary HTTP');
        },
        {
            open(socket) {
                equal(socket.readyState, WebSocket.OPEN);
                equal(socket.data.path, '/echo');
                equal(socket.protocol, 'echo');
                seen.push('open');
            },
            message(socket, message) {
                seen.push(typeof message);
                socket.send(message);
            },
            close(socket, code, reason) {
                equal(socket.readyState, WebSocket.CLOSED);
                serverClose([code, reason]);
            },
        },
    );
    let client;
    try {
        equal(await (await fetch(server.url)).text(), 'ordinary HTTP');
        client = new WebSocket(new URL('/echo', server.url), ['other', 'echo']);
        equal(client.readyState, WebSocket.CONNECTING);
        assertThrows(() => client.send('early'), { name: 'InvalidStateError' });
        await once(client, 'open');
        equal(client.readyState, WebSocket.OPEN);
        equal(client.protocol, 'echo');
        equal(client.extensions, '');
        assert(client.url.startsWith('ws://'));
        const text = once(client, 'message');
        client.send('hello ✓');
        const event = await text;
        equal(event.data, 'hello ✓');
        equal(event.origin, 'ws://127.0.0.1:' + server.port);
        assert(event instanceof MessageEvent);

        const blob = once(client, 'message');
        client.send(new Blob([new Uint8Array([1, 2, 3])]));
        const blobEvent = await blob;
        assert(blobEvent.data instanceof Blob);
        equal(new Uint8Array(await blobEvent.data.arrayBuffer()).join(','), '1,2,3');

        client.binaryType = 'arraybuffer';
        const binary = once(client, 'message');
        client.send(new Uint8Array([9, 4, 5, 9]).subarray(1, 3));
        const binaryEvent = await binary;
        assert(binaryEvent.data instanceof ArrayBuffer);
        equal(new Uint8Array(binaryEvent.data).join(','), '4,5');
        equal(seen.join(','), 'open,string,object,object');

        const close = once(client, 'close');
        client.close(4000, 'done');
        equal(client.readyState, WebSocket.CLOSING);
        const closeEvent = await close;
        assert(closeEvent instanceof CloseEvent);
        equal(closeEvent.code, 4000);
        equal(closeEvent.reason, 'done');
        equal(closeEvent.wasClean, true);
        equal(client.readyState, WebSocket.CLOSED);
        equal((await closed).join(','), '4000,done');
    } finally {
        client?.close();
        await server.stop(true);
    }
});

test('the server supports async upgrades and server-initiated close', async () => {
    const server = localServer(
        async (request, server) => {
            await Promise.resolve();
            if (server.upgrade(request)) return;
            return new Response('no upgrade', { status: 400 });
        },
        {
            open(socket) {
                socket.send('connected');
                socket.close(1000, 'finished');
            },
        },
    );
    const client = new WebSocket(server.url);
    try {
        const message = once(client, 'message');
        const closed = once(client, 'close');
        equal((await message).data, 'connected');
        const event = await closed;
        equal(event.code, 1000);
        equal(event.reason, 'finished');
        equal(event.wasClean, true);
    } finally {
        client.close();
        await server.stop(true);
    }
});

test('failed handshakes fire error then an abnormal close; invalid URLs and protocols throw', async () => {
    for (const url of ['file:///tmp/socket', 'ws://localhost/#', 'ws://a:b@localhost/']) {
        assertThrows(() => new WebSocket(url), { name: 'SyntaxError' });
    }
    assertThrows(() => new WebSocket('ws://localhost', ['x', 'x']), { name: 'SyntaxError' });
    assertThrows(() => new WebSocket('ws://localhost', 'bad protocol'), { name: 'SyntaxError' });
    const server = localServer(() => new Response('no upgrade'));
    try {
        const client = new WebSocket(server.url);
        const events = [];
        client.onerror = () => events.push('error');
        client.onclose = () => events.push('close');
        const event = await once(client, 'close');
        equal(events.join(','), 'error,close');
        equal(event.code, 1006);
        equal(event.wasClean, false);
    } finally {
        await server.stop(true);
    }
});

test('server shutdown drains sockets and force cancels a live connection', async () => {
    const server = localServer((request, server) => {
        if (server.upgrade(request)) return;
        return new Response('no upgrade');
    }, {});
    const client = new WebSocket(server.url);
    try {
        await once(client, 'open');
        let done = false;
        const stopping = server.stop().then(() => {
            done = true;
        });
        await Promise.resolve();
        equal(done, false);
        const closed = once(client, 'close');
        await server.stop(true);
        await stopping;
        equal((await closed).code, 1006);
        equal(server.listening, false);
    } finally {
        client.close();
        await server.stop(true);
    }
});

test('WebSocket rejects invalid close parameters and close during connection cancels the handshake', async () => {
    const server = localServer(() => new Response('no upgrade'));
    try {
        const client = new WebSocket(server.url);
        assertThrows(() => client.close(1001), { name: 'InvalidAccessError' });
        assertThrows(() => client.close(1000, '✓'.repeat(42)), { name: 'SyntaxError' });
        const closed = once(client, 'close');
        client.close();
        equal(client.readyState, WebSocket.CLOSING);
        equal((await closed).code, 1006);
    } finally {
        await server.stop(true);
    }
});

test('separate clients have independent data and message callbacks checkpoint microtasks', async () => {
    let next = 0;
    const order = [];
    const server = localServer(
        (request, server) => {
            if (server.upgrade(request, { data: ++next })) return;
            return new Response('no upgrade');
        },
        {
            message(socket, message) {
                order.push(message);
                queueMicrotask(() => order.push('micro:' + message));
                socket.send(socket.data + ':' + message);
            },
        },
    );
    let first, second;
    try {
        const iterator = Array.prototype[Symbol.iterator];
        try {
            Array.prototype[Symbol.iterator] = () => {
                throw new Error('unexpected internal iterator');
            };
            first = new WebSocket(server.url);
        } finally {
            Array.prototype[Symbol.iterator] = iterator;
        }
        await once(first, 'open');
        second = new WebSocket(server.url);
        await once(second, 'open');
        const a = once(first, 'message');
        const b = once(second, 'message');
        first.send('a');
        second.send('b');
        equal((await a).data, '1:a');
        equal((await b).data, '2:b');
        equal(order.length, 4);
        equal(order[1], 'micro:' + order[0]);
        equal(order[3], 'micro:' + order[2]);
    } finally {
        first?.close();
        second?.close();
        await server.stop(true);
    }
});
