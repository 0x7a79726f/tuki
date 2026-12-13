import cluster from 'node:cluster';
import { createServer } from 'node:http';

const server = createServer((_request, response) => {
    response.setHeader('connection', 'close');
    response.end(String(cluster.worker.id));
});
server.listen({ port: 0, host: '127.0.0.1' }, () => {
    cluster.worker.send({ port: server.address().port });
});
