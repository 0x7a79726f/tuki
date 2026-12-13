import cluster from 'node:cluster';

cluster.worker.on('message', (message) => {
    cluster.worker.send(message);
});
