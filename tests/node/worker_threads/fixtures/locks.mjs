import { parentPort, locks } from 'node:worker_threads';
await locks.request('worker-lock', async () => {
    parentPort.postMessage('held');
    await new Promise((resolve) => parentPort.once('message', resolve));
});
parentPort.postMessage('released');
