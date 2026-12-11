import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'fs';

const path = process.cwd() + '/data.txt';
const values = await Promise.all(Array.from({ length: 20 }, () => readFile(path, 'utf8')));

assert(values.every((value) => value === 'hello'));

for (const [target, encoding] of [
    [path + '.missing', 'utf8'],
    [path, 'unknown'],
]) {
    let rejected = false;

    try {
        await readFile(target, encoding);
    } catch (error) {
        rejected = true;

        assert(error instanceof Error);
    }

    assert(rejected);
}
await writeFile(path, 'updated');

equal(readFileSync(path, 'utf8'), 'updated');
writeFile(path + '.out', 'unawaited');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
