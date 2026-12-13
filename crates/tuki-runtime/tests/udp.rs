#![cfg(feature = "standard")]

mod support;
use support::Fixture;

#[tokio::test]
async fn tuki_udp_connected_datagrams_and_contexts() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "udp.mjs", r#"
        import udp, { udpSocket, Socket } from 'tuki:udp';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const als = new AsyncLocalStorage();
        const done = Promise.withResolvers();
        const decoder = new TextDecoder();
        let received = 0;
        const server = await als.run('server', () => udpSocket({
            hostname: '127.0.0.1',
            socket: {
                data(socket, bytes, port, address) {
                    equal(als.getStore(), 'server');
                    equal(address, '127.0.0.1');
                    received++;
                    // UDP sends are atomic; a failed nonblocking send is retried on drain.
                    if (!socket.send(bytes, port, address)) socket.data.push([bytes, port, address]);
                },
                drain(socket) {
                    while (socket.data.length) {
                        const [bytes, port, address] = socket.data[0];
                        if (!socket.send(bytes, port, address)) return;
                        socket.data.shift();
                    }
                },
                error(socket, error) { done.reject(error); },
            },
            data: [],
        }));
        equal(udp.udpSocket, udpSocket);
        assert(server instanceof Socket);
        assert(server.port > 0);
        const clients = [];
        try {
            await Promise.all(Array.from({ length: 16 }, (_, id) => als.run(id, async () => {
                const result = Promise.withResolvers();
                const payloads = ['', 'hello:' + id, 'last:' + id];
                const pending = payloads.slice();
                const seen = [];
                function send(socket) {
                    const count = socket.sendMany(pending);
                    pending.splice(0, count);
                }
                const socket = await udpSocket({
                    connect: { hostname: '127.0.0.1', port: server.port },
                    socket: {
                        data(socket, bytes, port, address) {
                            equal(als.getStore(), id);
                            equal(port, server.port);
                            equal(address, '127.0.0.1');
                            seen.push(decoder.decode(bytes));
                            if (seen.length === payloads.length) result.resolve();
                        },
                        drain: send,
                        error(socket, error) { result.reject(error); },
                    }
                });
                clients.push(socket);
                equal(socket.remoteAddress.port, server.port);
                send(socket);
                await result.promise;
                // Compare the set, not arrival order: UDP does not guarantee ordering.
                equal(seen.sort().join('|'), payloads.sort().join('|'));
                equal(als.getStore(), id);
                socket.close();
            })));
            equal(received, 48);
            equal(als.getStore(), undefined);
            let denied = false;
            try { await import('tuki:udp/private'); } catch { denied = true; }
            assert(denied);
        } finally {
            for (const socket of clients) socket.close();
            server.close();
        }
    "#).await.unwrap();
}

#[tokio::test]
async fn node_dgram_bind_send_connect_disconnect() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "dgram.mjs", r#"
        import dgram, { Socket, createSocket } from 'node:dgram';
        import { once } from 'node:events';
        import { Buffer } from 'node:buffer';
        import { createRequire } from 'node:module';
        equal(createRequire(import.meta.url)('dgram').createSocket, createSocket);
        equal(dgram.Socket, Socket);
        const server = createSocket('udp4');
        server.on('message', (bytes, info) => {
            assert(Buffer.isBuffer(bytes));
            equal(info.size, bytes.length);
            server.send(bytes, info.port, info.address);
        });
        server.bind(0, '127.0.0.1');
        await once(server, 'listening');
        assert(server.address().port > 0);
        assert(server.getRecvBufferSize() > 0);
        assert(server.getSendBufferSize() > 0);
        server.setBroadcast(true);
        equal(server.setTTL(64), 64);
        server.setMulticastLoopback(true);
        server.setMulticastTTL(2);
        const client = createSocket({ type: 'udp4', reuseAddr: true });
        try {
            let received = once(client, 'message');
            // First send implicitly binds and concatenates a scatter/gather payload.
            const sent = await new Promise((resolve, reject) => {
                client.send(['abc', Buffer.from('def')], server.address().port, '127.0.0.1',
                    (error, bytes) => error ? reject(error) : resolve(bytes));
            });
            equal(sent, 6);
            let [data, info] = await received;
            equal(data.toString(), 'abcdef');
            equal(info.port, server.address().port);
            equal(client.getSendQueueCount(), 0);
            equal(client.getSendQueueSize(), 0);
            await new Promise((resolve, reject) => client.connect(server.address().port, '127.0.0.1',
                error => error ? reject(error) : resolve()));
            equal(client.remoteAddress().port, server.address().port);
            received = once(client, 'message');
            client.send(Buffer.from('012345'), 2, 3);
            [data] = await received;
            equal(data.toString(), '234');
            received = once(client, 'message');
            client.send(Buffer.alloc(0));
            [data] = await received;
            equal(data.length, 0);
            client.disconnect();
            let disconnected = false;
            try { client.remoteAddress(); } catch (e) { disconnected = e.code === 'ERR_SOCKET_DGRAM_NOT_CONNECTED'; }
            assert(disconnected);
            received = once(client, 'message');
            client.send('again', server.address().port, '127.0.0.1');
            [data] = await received;
            equal(data.toString(), 'again');
        } finally {
            await new Promise(resolve => client.close(resolve));
            await new Promise(resolve => server.close(resolve));
        }
    "#).await.unwrap();
}

#[tokio::test]
async fn node_dgram_ref_and_unreferenced_sockets() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "udp-unref.mjs",
            r#"
        import { createSocket } from 'node:dgram';
        import { udpSocket } from 'tuki:udp';
        import { once } from 'node:events';
        const socket = createSocket('udp4');
        socket.bind(0, '127.0.0.1');
        await once(socket, 'listening');
        socket.unref();
        const native = await udpSocket({hostname: '127.0.0.1'});
        native.unref();
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn node_dgram_bind_conflict_and_close_during_bind() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "udp-close.mjs",
            r#"
        import { createSocket } from 'node:dgram';
        import { once } from 'node:events';
        const a = createSocket('udp4');
        a.bind(0, '127.0.0.1');
        await once(a, 'listening');
        const b = createSocket('udp4');
        const error = new Promise(resolve => b.once('error', resolve));
        b.bind(a.address().port, '127.0.0.1');
        equal((await error).code, 'EADDRINUSE');
        await new Promise(resolve => b.close(resolve));
        await new Promise(resolve => a.close(resolve));
        const c = createSocket('udp4');
        let listening = false;
        c.on('listening', () => { listening = true; });
        c.bind(0, '127.0.0.1');
        await new Promise(resolve => c.close(resolve));
        equal(listening, false);
    "#,
        )
        .await
        .unwrap();
}
