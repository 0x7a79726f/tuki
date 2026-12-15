# tuki:tcp

Raw TCP sockets with shared callback handlers. The extension uses Tokio and has no
dependency on Node compatibility modules.

```js
import { Server, Client } from 'tuki:tcp';

const server = new Server({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
        data(socket, bytes) {
            // end() owns its final payload until it has been written.
            socket.end(bytes);
        },
    },
});
server.listen();

const client = new Client({
    hostname: '127.0.0.1',
    port: server.port,
    socket: {
        open(socket) {
            socket.end('hello');
        },
        data(socket, bytes) {
            console.log(new TextDecoder().decode(bytes));
        },
        close() {
            void server.stop();
        },
    },
});
await client.connect();
```

Constructors do not perform I/O. listen() binds synchronously and returns the server. connect() returns a promise.
A Client may create multiple independent sockets with the same handlers.
Data handlers receive Uint8Array chunks, not messages. write() returns the
number of bytes accepted, which may be zero. Retain any remaining bytes and retry them on `drain`. Each write accepts at most 64 KiB. end(data) copies and flushes its final
payload before shutting down the write side. `terminate()` closes both sides.
pause() retains at most one in-flight read. timeout(seconds) emits an inactivity
notification without automatically closing the socket. The default automatically
ends the write side on remote EOF. Set `allowHalfOpen` to `true` to keep it open.
`Server.stop()` stops accepting connections and waits for existing ones to close. Pass `true` to terminate them immediately. A socket and its listener have independent ref/unref state.

The private `tuki:tcp/private` module defines the pull-based byte transport for
the node:net adapter. It is not a user-facing API. OS errors retain their
native errno, error kind and syscall. The Node adapter translates them to libuv error codes. TLS is supported through shared Rustls configuration. The public `tuki:tcp` API does not expose the full Node socket option set. For IPC sockets and Node-specific behavior, see [`node:net`](../node/js/net).

For one-shot use, `listen(options)` and `await connect(options)` are
convenience functions equivalent to constructing a Server or Client and
calling its corresponding method. Only connect() returns a promise. Binding a hostname may perform synchronous DNS resolution, like tuki:http. Accept and socket I/O remain nonblocking.
