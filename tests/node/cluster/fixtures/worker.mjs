import cluster from 'node:cluster';

cluster.worker.on('message', (message) => {
    if (message === 'disconnect') {
        cluster.worker.disconnect();
    } else {
        cluster.worker.send({
            message,
            id: cluster.worker.id,
            isWorker: cluster.isWorker,
            isPrimary: cluster.isPrimary,
            env: process.env.CLUSTER_TEST_VALUE,
            hiddenId: process.env.NODE_UNIQUE_ID === undefined,
            sameProcess: cluster.worker.process === process,
        });
    }
});
