# tuki:udp

UDP sockets with shared callbacks, implemented in Rust on Tokio and socket2.
The Node dgram extension imports tuki:udp/private rather than implementing
a second transport. The private module cannot be imported by user scripts.

```js
import { udpSocket } from 'tuki:udp';

const server = await udpSocket({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
        data(socket, bytes, port, address) {
            console.log(address, port, new TextDecoder().decode(bytes));
        },
    },
});

const client = await udpSocket({
    connect: { hostname: '127.0.0.1', port: server.port },
    socket: {
        drain(socket) {
            socket.send('hello');
        },
    },
});
if (!client.send('hello')) {
    // The drain callback retries the packet.
}
```

udpSocket() returns a promise for a bound Socket. With connect, the kernel
associates the socket with the resolved peer; there is no TCP-style handshake.
An unconnected socket uses send(data, port, IP), while a connected socket uses
send(data). Send returns true if the entire datagram was accepted by the OS,
or false on backpressure. It never resolves DNS or splits a packet. Receive
callbacks receive Uint8Array, source port and address. Empty packets are valid.

sendMany() accepts a flat array of data/port/IP triples for an unconnected
socket, or an array of payloads for a connected socket. It returns the count
of accepted packets. This initial version loops over nonblocking sends; it
does not implement sendmmsg or recvmmsg batching.

Socket options include broadcast, TTL, multicast TTL and loopback, membership,
multicast interface, source-specific IPv4 membership, ref/unref and close.
IPv6 multicast interfaces use a numeric interface index or numeric zone ID.
reusePort depends on the platform. Source-specific IPv6 multicast, jumbograms,
native batch syscalls and exact Node error/lifecycle parity remain future work.

node:dgram provides Socket/createSocket, bind, implicit binding, connect,
disconnect, send overloads, callbacks, message events with Buffer/rinfo,
address/remoteAddress, send queue counters, multicast and buffer options.
Inherited handles, cluster sharing, exact queue metrics, and full differential
coverage are not implemented.
