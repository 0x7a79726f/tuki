import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const inner = require('./inner.cjs');

let nested;

try {
    nested = require('./outer.mjs').inner;
} catch (error) {
    nested = error.code;
}

export { nested };
