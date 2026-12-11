import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let error;
try {
    await import('explicit-cjs/index.cjs');
} catch (caught) {
    error = caught;
}
assert(error instanceof SyntaxError, String(error));
console.log('@@TUKI_SCENARIO_COMPLETE@@');
