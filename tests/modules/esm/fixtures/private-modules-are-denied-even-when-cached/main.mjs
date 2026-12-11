import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
await import('node:fs');

for (const name of [
    'tuki:core/ops',
    'tuki:core/primordials',
    'tuki:core/bootstrap',
    'tuki:core/timers',
    'tuki:core/microtasks',
    'tuki:encoding/ops',
    'tuki:encoding/mod',
    'tuki:encoding/bytes',
    'tuki:node/buffer',
    'tuki:timers/ops',
    'tuki:timers/mod',
    'tuki:fs/ops',
    'tuki:fs/helpers',
    'tuki:console/ops',
    'core/ops',
    'tuki:core/../core/ops',
]) {
    let denied = false;

    try {
        await import(name);
    } catch {
        denied = true;
    }

    assert(denied, name);
}

const fs = await import('fs');

assert(!('readFileAsync' in fs));
console.log('@@TUKI_SCENARIO_COMPLETE@@');
