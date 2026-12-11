const { readFile } = require('node:fs/promises');
const { run } = require('./scenario.cjs');

run(readFile, __filename);
