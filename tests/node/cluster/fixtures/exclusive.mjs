import cluster from 'node:cluster';
import { createServer } from 'node:net';

const server = createServer((socket) => socket.end('hello'));
server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
    cluster.worker.send(server.address().port);
});
