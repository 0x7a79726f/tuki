// META: {"runtimes":["tuki"]}
import { Server, serve } from 'tuki:http';
import { test, assert, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

function localServer(fetch) {
    return serve({ hostname: '127.0.0.1', port: 0, fetch });
}

test('concurrent requests, redirects, cloned bodies and immutable network headers', async () => {
    const server = localServer(async (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/redirect') return Response.redirect(new URL('/echo', url), 307);
        return new Response(await request.text(), { headers: { 'x-method': request.method } });
    });
    try {
        const responses = await Promise.all(
            ['one', 'two', 'three'].map((body) =>
                fetch(new URL('/redirect', server.url), { method: 'POST', body }),
            ),
        );
        for (let i = 0; i < responses.length; i++) {
            const response = responses[i];
            equal(response.redirected, true);
            equal(response.headers.get('x-method'), 'POST');
            const clone = response.clone();
            equal(await clone.text(), ['one', 'two', 'three'][i]);
            equal(await response.text(), ['one', 'two', 'three'][i]);
            await assertRejects(async () => response.headers.set('x-test', '1'), {
                name: 'TypeError',
            });
        }
    } finally {
        await server.stop(true);
    }
    equal(server.pendingRequests, 0);
});

test('aborting a pending upload cancels its source with the original reason', async () => {
    const controller = new AbortController();
    const reason = new Error('upload cancelled');
    let cancelled;
    const body = new ReadableStream({
        cancel(value) {
            cancelled = value;
        },
    });
    const result = fetch('http://127.0.0.1:1/', {
        method: 'POST',
        body,
        duplex: 'half',
        signal: controller.signal,
    });
    controller.abort(reason);
    await assertRejects(() => result, { message: reason.message });
    equal(cancelled, reason);
    equal(body.locked, false);
});

test('cancelling a response propagates to the server response source', async () => {
    let cancelled;
    const cancellation = new Promise((resolve) => {
        cancelled = resolve;
    });
    const server = localServer(
        () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        controller.enqueue(new Uint8Array([65]));
                    },
                    cancel(reason) {
                        cancelled(reason);
                    },
                }),
            ),
    );
    try {
        const response = await fetch(server.url);
        const reader = response.body.getReader();
        equal((await reader.read()).value[0], 65);
        await reader.cancel();
        await cancellation;
        reader.releaseLock();
    } finally {
        await server.stop(true);
    }
});

test('forced shutdown aborts a pending request handler', async () => {
    let entered;
    const started = new Promise((resolve) => {
        entered = resolve;
    });
    let aborted;
    const cancelled = new Promise((resolve) => {
        aborted = resolve;
    });
    const server = localServer((request) => {
        entered();
        request.signal.addEventListener('abort', () => aborted(), { once: true });
        return new Promise(() => {});
    });
    const response = fetch(server.url);
    const failed = assertRejects(() => response, { name: 'TypeError' });
    await started;
    await server.stop(true);
    await failed;
    await cancelled;
    equal(server.pendingRequests, 0);
});

test('graceful shutdown waits for an active response and permits reuse', async () => {
    let finish;
    const body = new ReadableStream({
        start(controller) {
            finish = controller;
        },
    });
    const server = localServer(() => new Response(body));
    const response = await fetch(server.url);
    let stopped = false;
    const stopping = server.stop().then(() => {
        stopped = true;
    });
    await Promise.resolve();
    equal(stopped, false);
    finish.enqueue(new Uint8Array([66]));
    finish.close();
    equal(await response.text(), 'B');
    await stopping;
    equal(server.listening, false);
    server.reload({ fetch: () => new Response('restarted') }).listen();
    try {
        equal(await (await fetch(server.url)).text(), 'restarted');
    } finally {
        await server.stop(true);
    }
});

test('unsupported server transports are rejected before binding', async () => {
    for (const name of ['tls', 'unix', 'websocket']) {
        await assertRejects(
            async () =>
                new Server({
                    fetch: () => new Response('ok'),
                    [name]: {},
                }),
            { message: 'Unsupported server option: ' + name },
        );
    }
});
