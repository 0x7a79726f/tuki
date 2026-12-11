import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { readFile, writeFile } from 'fs';

for (const callback of [undefined, null, 1, {}]) {
    for (const operation of [
        () => readFile('absent', callback),
        () => writeFile('absent', 'value', callback),
    ]) {
        let rejected = false;

        try {
            operation();
        } catch (error) {
            rejected = error instanceof TypeError;
        }

        assert(rejected);
    }
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
