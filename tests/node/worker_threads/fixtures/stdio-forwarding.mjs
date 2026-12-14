import { Worker } from 'node:worker_threads';

const source = "console.log('worker stdout'); console.error('worker stderr');";

new Worker(source, { eval: true });
