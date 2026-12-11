import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let denied = false;

try {
    await (
        await import('./node:fs')
    ).default;
} catch {
    denied = true;
}

assert(denied);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
