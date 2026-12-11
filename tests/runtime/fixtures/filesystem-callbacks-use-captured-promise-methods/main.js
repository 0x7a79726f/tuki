import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { readFile } from 'fs';

const path = process.cwd() + '/data.txt';

Promise.prototype.then = () => {
    throw new Error('mutated then');
};
await new Promise((resolve, reject) =>
    readFile(path, 'utf8', (error, value) => {
        if (error) return reject(error);

        equal(value, 'captured');
        resolve();
    }),
);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
