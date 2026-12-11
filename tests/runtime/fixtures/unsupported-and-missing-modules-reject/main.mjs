import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const name of [
    'unknown-package',
    'node:missing',
    'tuki:missing',
    './absent.js',
    './missing',
]) {
    let failed = false;

    try {
        await import(name);
    } catch (error) {
        failed = true;

        assert(error instanceof Error);
    }

    assert(failed, name);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
