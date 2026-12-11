import fs = require('node:fs');

const readFile: typeof fs.readFileSync = fs.readFileSync;

function fail(): never {
    throw new Error('typed failure');
}

// Named exports are detected from an object literal, as in Node.
export = { readFile, fail };
