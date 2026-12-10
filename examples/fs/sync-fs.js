import { writeFileSync, readFileSync } from 'node:fs';

const path = './examples/fs/sync-fs.txt';
const content = 'Hello from sync fs!';

writeFileSync(path, content);

console.log(`Wrote to ${path}`);

const writtenContent = readFileSync(path, 'utf-8');

console.log(writtenContent);
