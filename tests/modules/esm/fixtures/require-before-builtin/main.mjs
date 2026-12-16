import './uses-require.mjs';
import { isMainThread } from 'node:worker_threads';

console.log('main', isMainThread);
