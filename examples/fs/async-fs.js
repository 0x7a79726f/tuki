import { writeFile, readFile } from 'node:fs/promises';

const path = './examples/fs/async-fs.txt';
const content = 'Hello from async fs!';

await writeFile(path, content);

console.log(`Wrote to ${path}`);

const writtenContent = await readFile(path, 'utf-8');

console.log(writtenContent);
