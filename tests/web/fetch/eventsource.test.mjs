// META: {"runtimes":["tuki"]}
import { serve } from 'tuki:http';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const waitFor = (target, type) =>
    new Promise((resolve) => target.addEventListener(type, resolve, { once: true }));

function server(fetch) {
    return serve({ hostname: '127.0.0.1', port: 0, fetch });
}

test('MessageEvent uses its HTML interface conversions', () => {
    const event = new MessageEvent('message', { data: 7, origin: 12, lastEventId: 34 });
    equal(event.data, 7);
    equal(event.origin, '12');
    equal(event.lastEventId, '34');
    equal(event.source, null);
    equal(event.ports.length, 0);
});

test('EventSource parses UTF-8 events across chunks and supports event handlers', async () => {
    const instance = server(() => {
        const chunks = [
            [0xef, 0xbb],
            [0xbf, 0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0xe2],
            [0x9c, 0x93, 0x0d],
            [0x0a, 0x69, 0x64, 0x3a, 0x20, 0x31, 0x0d, 0x0d],
            [0x65, 0x76, 0x65, 0x6e, 0x74, 0x3a, 0x20, 0x75, 0x70, 0x64, 0x61, 0x74, 0x65],
            [0x0a, 0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0x6f, 0x6b, 0x0a, 0x0a],
        ];
        let index = 0;
        return new Response(
            new ReadableStream({
                pull(controller) {
                    if (index === chunks.length) controller.close();
                    else controller.enqueue(new Uint8Array(chunks[index++]));
                },
            }),
            { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
        );
    });
    const source = new EventSource(instance.url + '#ignored');
    try {
        assert(!source.url.includes('#ignored'));
        equal(source.withCredentials, false);
        const opened = waitFor(source, 'open');
        const message = waitFor(source, 'message');
        const custom = waitFor(source, 'update');
        await opened;
        const [first, second] = await Promise.all([message, custom]);
        equal(first.data, '✓');
        equal(first.lastEventId, '1');
        equal(first.origin, 'http://127.0.0.1:' + instance.port);
        equal(second.data, 'ok');
        equal(second.lastEventId, '1');
        source.close();
        equal(source.readyState, EventSource.CLOSED);
    } finally {
        source.close();
        await instance.stop(true);
    }
});

test('EventSource reconnects with Last-Event-ID and accepts retry fields', async () => {
    let requests = 0;
    let lastEventId;
    const instance = server((request) => {
        requests++;
        if (requests === 1) {
            return new Response('retry: 0\nid: saved\ndata: one\n\n', {
                headers: { 'content-type': 'text/event-stream' },
            });
        }
        lastEventId = request.headers.get('last-event-id');
        return new Response('data: two\n\n', {
            headers: { 'content-type': 'text/event-stream' },
        });
    });
    const source = new EventSource(instance.url);
    try {
        const received = [];
        source.addEventListener('message', (event) => {
            received.push(event.data);
            if (received.length === 2) source.close();
        });
        await new Promise((resolve) => {
            source.addEventListener('message', () => {
                if (received.length === 2) resolve();
            });
        });
        equal(received.join(','), 'one,two');
        equal(lastEventId, 'saved');
        assert(requests >= 2);
    } finally {
        source.close();
        await instance.stop(true);
    }
});

test('EventSource closes on 204 and rejects invalid URLs', async () => {
    const instance = server(() => new Response(null, { status: 204 }));
    try {
        let errors = 0;
        const source = new EventSource(instance.url);
        source.onerror = () => errors++;
        await new Promise((resolve) => {
            const poll = () => {
                if (source.readyState === EventSource.CLOSED) resolve();
                else setTimeout(poll, 1);
            };
            poll();
        });
        equal(errors, 0);
        assertThrows(() => new EventSource('file:///events'), { name: 'SyntaxError' });
        source.close();
    } finally {
        await instance.stop(true);
    }
});

test('EventSource permanently closes for an invalid event stream response', async () => {
    const instance = server(
        () => new Response('nope', { headers: { 'content-type': 'text/plain' } }),
    );
    const source = new EventSource(instance.url);
    try {
        const error = waitFor(source, 'error');
        await error;
        equal(source.readyState, EventSource.CLOSED);
    } finally {
        source.close();
        await instance.stop(true);
    }
});

test('EventSource applies credentials mode and close stops a pending stream', async () => {
    let requests = 0;
    const instance = server((request) => {
        requests++;
        return new Response(new ReadableStream(), {
            headers: { 'content-type': 'text/event-stream' },
        });
    });
    const source = new EventSource(instance.url, { withCredentials: true });
    try {
        await waitFor(source, 'open');
        equal(source.withCredentials, true);
        source.close();
        await new Promise((resolve) => setTimeout(resolve, 10));
        equal(source.readyState, EventSource.CLOSED);
        equal(requests, 1);
    } finally {
        source.close();
        await instance.stop(true);
    }
});
