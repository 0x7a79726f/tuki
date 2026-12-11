import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { readFile } from 'node:fs';

const path = process.cwd() + '/data.txt';

await new Promise((resolve, reject) => {
    readFile(path, 'utf8', (error, value) => {
        if (error) return reject(error);

        equal(value, 'callback');
        readFile(path, 'utf8', (error, again) => {
            if (error) return reject(error);

            equal(again, value);
            setImmediate(resolve);
        });
    });
});
console.log('@@TUKI_SCENARIO_COMPLETE@@');
