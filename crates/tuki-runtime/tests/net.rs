#![cfg(feature = "standard")]

mod support;
use support::Fixture;

#[tokio::test]
async fn node_net_concurrent_connections_and_preconnect_writes() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "net.mjs", r#"
        import net, { Socket, Server, createServer, createConnection } from 'node:net';
        import { Duplex } from 'node:stream';
        import { once } from 'node:events';
        import { AsyncLocalStorage } from 'node:async_hooks';
        import { Buffer } from 'node:buffer';
        import { createRequire } from 'node:module';
        const require = createRequire(import.meta.url);
        equal(require('net').Socket, Socket);
        equal(net.connect, createConnection);
        equal(net.isIP('127.0.0.1'), 4);
        equal(net.isIP('::1'), 6);
        equal(net.isIP('01.0.0.1'), 0);
        equal(net.isIP('localhost'), 0);
        const als = new AsyncLocalStorage();
        const server = createServer({ allowHalfOpen: true }, socket => {
            equal(als.getStore(), 'listener');
            assert(socket instanceof Duplex);
            const chunks = [];
            socket.on('data', chunk => {
                equal(als.getStore(), 'listener');
                chunks.push(chunk);
            });
            socket.on('end', () => socket.end(Buffer.concat(chunks)));
        });
        assert(server instanceof Server);
        equal(server.listening, false);
        als.run('listener', () => server.listen(0, '127.0.0.1'));
        await once(server, 'listening');
        const address = server.address();
        equal(address.family, 'IPv4');
        assert(address.port > 0);
        try {
            await Promise.all(Array.from({ length: 32 }, (_, id) => als.run(id, async () => {
                const socket = createConnection(address.port, '127.0.0.1');
                assert(socket instanceof Socket);
                assert(socket.connecting);
                const result = [];
                socket.on('data', chunk => {
                    equal(als.getStore(), id);
                    result.push(chunk);
                });
                const closed = once(socket, 'close');
                socket.write('request:');
                socket.end(String(id));
                const [hadError] = await closed;
                equal(hadError, false);
                equal(Buffer.concat(result).toString(), 'request:' + id);
                equal(socket.bytesRead, 8 + String(id).length);
                equal(socket.bytesWritten, 8 + String(id).length);
                equal(als.getStore(), id);
            })));
        } finally {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        equal(server.listening, false);
        equal(server.address(), null);
        equal(als.getStore(), undefined);
        const failed = createConnection(address.port, '127.0.0.1');
        const error = await new Promise(resolve => failed.once('error', resolve));
        equal(error.code, 'ECONNREFUSED');
        equal(error.syscall, 'connect');
        equal(error.port, address.port);
    "#).await.unwrap();
}

#[tokio::test]
async fn node_net_backpressure_and_graceful_server_close() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "net-pressure.mjs", r#"
        import { createServer, connect } from 'node:net';
        import { once } from 'node:events';
        import { Buffer } from 'node:buffer';
        const size = 512 * 1024;
        let received = 0;
        const server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, socket => {
            equal(socket.isPaused(), true);
            setTimeout(() => {
                socket.on('data', data => { received += data.length; });
                socket.on('end', () => socket.end('ok'));
                socket.resume();
            }, 5);
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const connection = once(server, 'connection');
        const socket = connect({ port: server.address().port, host: '127.0.0.1', highWaterMark: 1024 });
        const closed = once(socket, 'close');
        const replies = [];
        socket.on('data', data => replies.push(data));
        await connection;
        const count = await new Promise((resolve, reject) => server.getConnections((e, n) => e ? reject(e) : resolve(n)));
        equal(count, 1);
        let stopped = false;
        const stopping = new Promise((resolve, reject) => server.close(e => {
            if (e) reject(e);
            else { stopped = true; resolve(); }
        }));
        equal(stopped, false);
        equal(socket.write(Buffer.alloc(size, 42)), false);
        await once(socket, 'drain');
        socket.end();
        await closed;
        await stopping;
        equal(received, size);
        equal(Buffer.concat(replies).toString(), 'ok');
        equal(stopped, true);
    "#).await.unwrap();
}

#[tokio::test]
async fn node_net_destroy_during_connect_and_unref() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "net-cancel.mjs",
            r#"
        import { createServer, connect } from 'node:net';
        import { once } from 'node:events';
        const server = createServer(socket => socket.destroy());
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const socket = connect(server.address().port, '127.0.0.1');
        let connected = false;
        socket.on('connect', () => { connected = true; });
        const closed = once(socket, 'close');
        socket.destroy();
        await closed;
        equal(connected, false);
        server.unref();
        await new Promise(resolve => server.close(resolve));
        const idle = createServer();
        idle.listen(0, '127.0.0.1');
        await once(idle, 'listening');
        idle.unref();
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn tuki_tcp_convenience_functions() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "tcp-functions.mjs",
            r#"
        import tcp, { listen, connect, Server, Socket } from 'tuki:tcp';
        equal(tcp.listen, listen);
        equal(tcp.connect, connect);
        const server = listen({
            hostname: '127.0.0.1', port: 0,
            socket: { data(socket, data) { socket.end(data); } }
        });
        assert(server instanceof Server);
        equal(server.listening, true);
        assert(server.port > 0);
        const done = Promise.withResolvers();
        const chunks = [];
        try {
            const socket = await connect({
                hostname: '127.0.0.1', port: server.port, data: 42,
                socket: {
                    open(socket) { equal(socket.data, 42); socket.end('hello'); },
                    data(socket, bytes) { for (const byte of bytes) chunks.push(byte); },
                    close(socket, error) { if (error) done.reject(error); else done.resolve(); }
                }
            });
            assert(socket instanceof Socket);
            await done.promise;
            equal(new TextDecoder().decode(new Uint8Array(chunks)), 'hello');
        } finally { await server.stop(true); }
    "#,
        )
        .await
        .unwrap();
}
