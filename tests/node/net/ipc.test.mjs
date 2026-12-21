import { createServer, connect, Socket } from 'node:net';
import { createServer as createHttpServer, get } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pid, platform, versions } from 'node:process';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

const unixOnly =
    platform === 'win32' ? 'Windows uses named pipes instead of socket files' : undefined;
const windowsOnly = platform !== 'win32' ? 'Windows named pipes only' : undefined;
let nextPipe = 0;

// Socket paths are limited to about 100 bytes, so keep the directory name short.
function socketPath(name) {
    if (platform === 'win32') {
        return {
            path: `\\\\.\\pipe\\tuki-test-${pid}-${Date.now()}-${nextPipe++}-${name}`,
            cleanup: () => {},
        };
    }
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
    { skip: unixOnly },
);

test('connect accepts a path option and a Socket can connect to it', async () => {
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
});

test('connecting to a missing socket file fails with ENOENT', async () => {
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
});

test('listening on a path that is in use fails with EADDRINUSE', async () => {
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
});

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
    { skip: unixOnly },
);

test('an HTTP request reaches a server listening on a socket path', async () => {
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
});

test('a pipe client receives a slow response after ending its side', async () => {
    const { path, cleanup } = socketPath('slow.sock');
    const chunks = Array.from({ length: 10 }, (_, index) => `chunk ${index};`);
    const server = createServer({ allowHalfOpen: true }, (socket) => {
        socket.once('data', () => {
            let index = 0;
            const timer = setInterval(() => {
                socket.write(chunks[index++]);
                if (index === chunks.length) {
                    clearInterval(timer);
                    socket.end();
                }
            }, 10);
        });
    });

    try {
        await listen(server, path);
        const client = connect(path);
        await once(client, 'connect');
        client.setEncoding('utf8');
        let received = '';
        client.on('data', (chunk) => (received += chunk));
        client.end('request');
        await once(client, 'close');
        await close(server);

        // Windows pipes cannot half-close, so the client keeps reading until
        // the server has been silent for a while instead of a fixed delay.
        equal(received, chunks.join(''));
    } finally {
        cleanup();
    }
});

test('a pipe server keeps accepting after clients disconnect immediately', async () => {
    const { path, cleanup } = socketPath('abrupt.sock');
    const server = createServer((socket) => {
        socket.on('error', () => {});
        socket.end('ready');
    });

    try {
        await listen(server, path);
        await Promise.all(
            Array.from({ length: 20 }, async () => {
                const client = connect(path);
                client.on('error', () => {});
                client.destroy();
                await once(client, 'close');
            }),
        );
        const client = connect(path);
        client.setEncoding('utf8');
        let received = '';
        client.on('data', (chunk) => (received += chunk));
        await once(client, 'end');
        const listening = server.listening;
        await close(server);

        equal(listening, true);
        equal(received, 'ready');
    } finally {
        cleanup();
    }
});

test(
    'Windows pipes carry concurrent byte streams and can listen again after close',
    async () => {
        const { path } = socketPath('concurrent');
        const server = createServer((socket) => {
            socket.on('data', (chunk) => socket.write(chunk));
        });
        const clients = [];
        try {
            await listen(server, path);
            equal(server.address(), path);
            await Promise.all(
                Array.from({ length: 8 }, async (_, index) => {
                    const client = connect(path);
                    clients.push(client);
                    await once(client, 'connect');
                    equal(client.remoteAddress, undefined);
                    equal(client.remotePort, undefined);
                    client.setNoDelay(true).setKeepAlive(true);
                    const message = Buffer.alloc(192 * 1024, index + 1);
                    const received = [];
                    let size = 0;
                    const done = new Promise((resolve, reject) => {
                        client.on('error', reject);
                        client.on('data', (chunk) => {
                            received.push(chunk);
                            size += chunk.length;
                            if (size >= message.length) resolve();
                        });
                    });
                    client.write(message);
                    await done;
                    equal(Buffer.concat(received).equals(message), true);
                    const closed = once(client, 'close');
                    client.end();
                    await closed;
                }),
            );
            await close(server);
            await listen(server, path);
            equal(server.address(), path);
            await close(server);
        } finally {
            for (const client of clients) client.destroy();
            if (server.listening) await close(server);
        }
    },
    { skip: windowsOnly },
);

test(
    'Windows pipe servers finish writes before closing the connection',
    async () => {
        const { path } = socketPath('end');
        const message = Buffer.alloc(256 * 1024, 42);
        const server = createServer((socket) => socket.end(message));
        let client;
        try {
            await listen(server, path);
            client = connect(path);
            const chunks = [];
            client.on('data', (chunk) => chunks.push(chunk));
            await once(client, 'end');
            equal(Buffer.concat(chunks).equals(message), true);
            await close(server);
        } finally {
            client?.destroy();
            if (server.listening) await close(server);
        }
    },
    { skip: windowsOnly },
);

test(
    'Windows named pipes interoperate with a Node.js process in both directions',
    async () => {
        const { path } = socketPath('node-client');
        const server = createServer((socket) => socket.end('from Tuki'));
        let child;
        try {
            await listen(server, path);
            child = spawn('node', [
                '-e',
                `const net = require('node:net');
                if (process.versions.tuki) throw new Error('expected Node.js');
                const socket = net.connect(process.argv[1]);
                socket.setEncoding('utf8');
                let data = '';
                socket.on('data', chunk => data += chunk);
                socket.on('end', () => {
                    if (data !== 'from Tuki') throw new Error(data);
                });`,
                path,
            ]);
            const [code] = await once(child, 'close');
            equal(code, 0);
            await close(server);
        } finally {
            if (child?.exitCode === null) child.kill();
            if (server.listening) await close(server);
        }

        const other = socketPath('node-server').path;
        const nodeServer = spawn('node', [
            '-e',
            `const net = require('node:net');
            if (process.versions.tuki) throw new Error('expected Node.js');
            const server = net.createServer(socket => {
                socket.end('from Node');
                server.close();
            });
            server.listen(process.argv[1], () => console.log('ready'));`,
            other,
        ]);
        const childClosed = once(nodeServer, 'close');
        let client;
        try {
            await Promise.race([
                once(nodeServer.stdout, 'data'),
                childClosed.then(() => {
                    throw new Error('Node pipe server exited before listening');
                }),
            ]);
            client = connect(other);
            let received = '';
            client.setEncoding('utf8');
            client.on('data', (chunk) => (received += chunk));
            await once(client, 'end');
            equal(received, 'from Node');
            const [code] = await childClosed;
            equal(code, 0);
        } finally {
            client?.destroy();
            if (nodeServer.exitCode === null) nodeServer.kill();
        }
    },
    { skip: windowsOnly ?? (versions.tuki ? undefined : 'Requires a Tuki parent process') },
);
