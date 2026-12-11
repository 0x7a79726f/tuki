import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let error;
try {
    await import('./unsupported.d.mts');
} catch (caught) {
    error = caught;
}
assert(error instanceof Error);
assert(error.message.includes('declaration'), error.message);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
