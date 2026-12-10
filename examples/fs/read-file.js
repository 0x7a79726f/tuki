import { readFileSync } from 'node:fs'

const path = './examples/fs/read-file.js';
const content = readFileSync(path);

console.log(`Content of ${path}:`);
console.log(content);