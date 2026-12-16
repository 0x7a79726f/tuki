// META: {"runtimes":["tuki"]}
import { serve } from 'tuki:http';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('native HTTP aborts the request signal when the client disconnects', async () => {
    const { promise: entered, resolve: enter } = Promise.withResolvers();
    const { promise: aborted, resolve: abort } = Promise.withResolvers();
    const server = serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
            if (request.url.endsWith('/wait')) {
                request.signal.addEventListener('abort', () => abort(request.signal.reason));
                enter();
                return new Promise(() => {});
            }
            return new Response('ok');
        },
    });
    const waiting = await httpConnection(server.port);
    const next = await httpConnection(server.port);
    try {
        waiting.request('/wait').catch(() => {});
        await entered;
        await waiting.close();

        const reason = await aborted;
        equal(reason.name, 'AbortError');

        const response = await next.request('/after');
        equal(response.body.toString(), 'ok');
    } finally {
        await next.close();
        await server.stop(true);
    }
});

test('native HTTP leaves the signal of a completed request unaborted', async () => {
    let saved;
    const server = serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
            saved = request;
            return new Response('done');
        },
    });
    const client = await httpConnection(server.port);
    try {
        equal((await client.request('/')).body.toString(), 'done');
        await new Promise((resolve) => setTimeout(resolve, 10));
        equal(saved.signal.aborted, false);
    } finally {
        await client.close();
        await server.stop(true);
    }
});
