import { createServer, OutgoingMessage } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

async function listen(handler) {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    return server;
}

// Send a raw request so header names and repeats reach the parser unchanged.
async function rawRequest(port, head) {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.end(head);

    let response = '';
    for await (const chunk of socket) response += chunk;

    return response;
}

// Chunk boundaries are not part of the contract, so compare the decoded body.
function decodeChunked(body) {
    let decoded = '';
    let offset = 0;

    while (true) {
        const lineEnd = body.indexOf('\r\n', offset);
        const size = parseInt(body.slice(offset, lineEnd), 16);

        if (size === 0) return decoded;

        decoded += body.slice(lineEnd + 2, lineEnd + 2 + size);
        offset = lineEnd + 2 + size + 2;
    }
}

test('request headers are an ordinary object like Node', async () => {
    let observed;
    const server = await listen((request, response) => {
        observed = request.headers;
        response.end();
    });

    try {
        await rawRequest(
            server.address().port,
            'GET / HTTP/1.1\r\nHost: x\r\nconstructor: a\r\n__proto__: b\r\n' +
                'Set-Cookie: a=1\r\nSet-Cookie: b=2\r\nAccept: x\r\nAccept: y\r\n' +
                'Connection: close\r\n\r\n',
        );

        equal(Object.getPrototypeOf(observed), Object.prototype);
        assert(observed.hasOwnProperty('host'));
        equal(observed.constructor, 'a');
        assert(!Object.hasOwn(observed, '__proto__'));
        equal(observed['set-cookie'].join(), 'a=1,b=2');
        equal(observed.accept, 'x, y');
    } finally {
        server.close();
    }
});

test('_implicitHeader commits the status line and _header exposes it', async () => {
    let before;
    let after;
    const server = await listen((request, response) => {
        before = response._header;
        response.statusCode = 201;
        response._implicitHeader();
        after = response._header;
        response.end('created');
    });

    try {
        const reply = await rawRequest(
            server.address().port,
            'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
        );

        equal(before, null);
        assert(after.startsWith('HTTP/1.1 201 Created\r\n'));
        assert(after.endsWith('\r\n\r\n'));
        assert(reply.startsWith('HTTP/1.1 201 Created\r\n'));
        assert(reply.includes('created'));
    } finally {
        server.close();
    }
});

test('middleware that wraps write and end around _implicitHeader still responds', async () => {
    // The pattern used by the `compression` package.
    const server = await listen((request, response) => {
        const write = response.write;
        const end = response.end;

        response.write = function (chunk, encoding) {
            if (!this._header) this._implicitHeader();
            return write.call(this, chunk, encoding);
        };
        response.end = function (chunk, encoding) {
            if (!this._header) this._implicitHeader();
            return end.call(this, chunk, encoding);
        };

        response.setHeader('Content-Type', 'text/plain');
        response.write('one ');
        response.end('two');
    });

    try {
        const reply = await rawRequest(
            server.address().port,
            'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
        );
        const body = reply.slice(reply.indexOf('\r\n\r\n') + 4);

        assert(reply.startsWith('HTTP/1.1 200 OK\r\n'));
        assert(/transfer-encoding: chunked/i.test(reply));
        equal(decodeChunked(body), 'one two');
    } finally {
        server.close();
    }
});

test('OutgoingMessage does not implement _implicitHeader itself', () => {
    assertThrows(() => new OutgoingMessage()._implicitHeader(), {
        code: 'ERR_METHOD_NOT_IMPLEMENTED',
        message: 'The _implicitHeader() method is not implemented',
    });
});
