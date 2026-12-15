import { createServer, connect, Socket } from 'node:net';
import { createServer as createHttpServer, get } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platform } from 'node:process';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

const skip = platform === 'win32' ? 'Windows uses named pipes instead of socket files' : undefined;

// Socket paths are limited to about 100 bytes, so keep the directory name short.
function socketPath(name) {
    const directory = mkdtempSync(join(tmpdir(), 'ipc-'));
    return { path: join(directory, name), cleanup: () => rmSync(directory, { recursive: true }) };
}

function listen(server, options) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(options, () => {
            server.off('error', reject);
            resolve();
        });
    });
}

function close(server) {
    return new Promise((resolve) => server.close(resolve));
}

test(
    'a pipe server echoes data, reports its path and removes the socket file on close',
    async () => {
        const { path, cleanup } = socketPath('echo.sock');
        const server = createServer((socket) => socket.pipe(socket));

        try {
            await listen(server, path);
            const listening = server.address();
            const created = existsSync(path);

            const client = connect(path);
            await once(client, 'connect');
            const remoteAddress = client.remoteAddress;
            const remotePort = client.remotePort;
            const chunks = [];
            client.on('data', (chunk) => chunks.push(chunk));
            client.end('hello over a pipe');
            await once(client, 'end');
            await close(server);

            equal(listening, path);
            equal(created, true);
            equal(remoteAddress, undefined);
            equal(remotePort, undefined);
            equal(Buffer.concat(chunks).toString(), 'hello over a pipe');
            equal(existsSync(path), false);
        } finally {
            cleanup();
        }
    },
    { skip },
);

test(
    'connect accepts a path option and a Socket can connect to it',
    async () => {
        const { path, cleanup } = socketPath('options.sock');
        const server = createServer((socket) => socket.end('ready'));

        try {
            await listen(server, { path });
            const socket = new Socket();
            const connected = once(socket, 'connect');
            socket.connect({ path });
            await connected;
            socket.setEncoding('utf8');
            let received = '';
            socket.on('data', (chunk) => (received += chunk));
            await once(socket, 'end');
            await close(server);

            equal(received, 'ready');
        } finally {
            cleanup();
        }
    },
    { skip },
);

test(
    'connecting to a missing socket file fails with ENOENT',
    async () => {
        const { path, cleanup } = socketPath('missing.sock');

        try {
            const client = connect(path);
            const [error] = await once(client, 'error');

            equal(error.code, 'ENOENT');
            equal(error.syscall, 'connect');
            equal(error.address, path);
        } finally {
            cleanup();
        }
    },
    { skip },
);

test(
    'listening on a path that is in use fails with EADDRINUSE',
    async () => {
        const { path, cleanup } = socketPath('busy.sock');
        const first = createServer();
        const second = createServer();

        try {
            await listen(first, path);
            second.listen(path);
            const [error] = await once(second, 'error');
            await close(first);

            equal(error.code, 'EADDRINUSE');
            equal(error.syscall, 'listen');
            equal(second.listening, false);
        } finally {
            cleanup();
        }
    },
    { skip },
);

test(
    'readableAll and writableAll widen the socket file permissions',
    async () => {
        const { path, cleanup } = socketPath('mode.sock');
        const server = createServer();

        try {
            await listen(server, { path, readableAll: true, writableAll: true });
            const mode = statSync(path).mode & 0o666;
            await close(server);

            equal(mode, 0o666);
        } finally {
            cleanup();
        }
    },
    { skip },
);

test(
    'an HTTP request reaches a server listening on a socket path',
    async () => {
        const { path, cleanup } = socketPath('http.sock');
        const server = createHttpServer((request, response) => {
            response.end(request.method + ' ' + request.url);
        });

        try {
            await listen(server, path);
            const response = await new Promise((resolve, reject) => {
                get({ socketPath: path, path: '/status?x=1' }, resolve).on('error', reject);
            });
            response.setEncoding('utf8');
            let body = '';
            for await (const chunk of response) body += chunk;
            await close(server);

            equal(response.statusCode, 200);
            equal(body, 'GET /status?x=1');
        } finally {
            cleanup();
        }
    },
    { skip },
);
