import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const loads = [
    import('./shared.mjs'),
    import('./shared.mjs'),
    import('./consumer.cjs'),
    import('./slow.mjs'),
    import('./slow.mjs'),
];
const required = require('./shared.mjs');
const [first, second, consumer, slow, slowAgain] = await Promise.all(loads);

console.log(
    JSON.stringify([
        first === second,
        first === required,
        consumer.default === first.value,
        slow === slowAgain,
        globalThis.sharedEvaluations,
        globalThis.slowEvaluations,
    ]),
);
