import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const name of ['console', 'fs', 'fs/promises', 'timers', 'timers/promises', 'util']) {
    equal(await import(name), await import(`node:${name}`));
}

const timers = await import('node:timers');

equal(timers.setTimeout, globalThis.setTimeout);
equal(timers.default.setImmediate, setImmediate);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
