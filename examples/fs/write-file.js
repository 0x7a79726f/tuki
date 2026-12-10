import { writeFileSync, readFileSync } from 'node:fs'

const path = './examples/fs/write-file.txt';
const content = 'Hello, World!';

writeFileSync(path, content);

console.log(`Wrote to ${path}`);

const writtenContent = readFileSync(path, 'utf-8');
console.log(writtenContent);