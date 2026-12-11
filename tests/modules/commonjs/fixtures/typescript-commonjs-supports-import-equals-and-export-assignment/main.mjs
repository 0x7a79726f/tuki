import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { readFileSync } from 'node:fs';
import values, { readFile } from './values.cts';

equal(readFile, readFileSync);
equal(values.readFile, readFile);

try {
    values.fail();
} catch (error) {
    assert(error.stack.includes('values.cts:6:'), error.stack);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
