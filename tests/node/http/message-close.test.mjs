import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

async function listen(handler) {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server;
}

// events.once() would add an 'error' listener, and messages emit 'error' only to one.
function closed(stream) {
    return new Promise((resolve) => stream.on('close', resolve));
}

function record(request, response, events) {
    for (const name of ['end', 'aborted', 'close']) {
        request.on(name, () => events.push('request:' + name));
    }
    for (const name of ['prefinish', 'finish', 'close']) {
        response.on(name, () => events.push('response:' + name));
    }
}

test('a finished exchange ends and closes both messages in Node order', async () => {
    const events = [];
    let requestClosed;
    let finishedAfterEnd;
    let socketAtFinish;
    const server = await listen((request, response) => {
        record(request, response, events);
        response.on('finish', () => {
            socketAtFinish = response.socket;
        });
        requestClosed = closed(request);
        response.end('ok');
        finishedAfterEnd = response.finished;
    });
    const client = await httpConnection(server.address().port);

    try {
        equal((await client.request()).body.toString(), 'ok');
        await requestClosed;

        equal(
            events.join(' '),
            'response:prefinish response:finish request:end response:close request:close',
        );
        equal(finishedAfterEnd, true);
        equal(socketAtFinish, null);
    } finally {
        await client.close();
        await new Promise((resolve) => server.close(resolve));
    }
});

test('an unread request body is discarded and the connection is reused', async () => {
    const bodies = [];
    const server = await listen((request, response) => {
        if (request.method === 'GET') {
            request.on('data', (chunk) => bodies.push(chunk.toString()));
        }
        response.end(request.method);
    });
    const client = await httpConnection(server.address().port);

    try {
        const post = await client.request('/', {
            method: 'POST',
            headers: { 'content-length': '5' },
            body: 'hello',
        });
        const get = await client.request();

        equal(post.body.toString(), 'POST');
        equal(get.body.toString(), 'GET');
        equal(bodies.length, 0);
    } finally {
        await client.close();
        await new Promise((resolve) => server.close(resolve));
    }
});

test('losing the connection aborts the request and closes the response', async () => {
    const events = [];
    let received;
    const arrived = new Promise((resolve) => {
        received = resolve;
    });
    const server = await listen((request, response) => {
        record(request, response, events);
        received({ request, response });
    });
    const socket = connect(server.address().port, '127.0.0.1');

    try {
        await once(socket, 'connect');
        socket.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 10\r\n\r\nhello');
        const { request, response } = await arrived;
        const bothClosed = Promise.all([closed(request), closed(response)]);

        socket.destroy();
        await bothClosed;

        equal(events.includes('request:aborted'), true);
        equal(events.includes('request:end'), false);
        equal(events.includes('response:finish'), false);
        equal(request.aborted, true);
        equal(response.destroyed, true);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
