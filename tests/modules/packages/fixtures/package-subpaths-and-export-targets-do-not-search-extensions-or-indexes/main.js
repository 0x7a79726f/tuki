import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const specifier of [
    'legacy-subpaths/feature',
    'legacy-subpaths/directory',
    'root-export',
    'exports/missing-extension',
    'exports/directory',
]) {
    let caught;

    try {
        await import(specifier);
    } catch (error) {
        caught = error;
    }

    assert(caught, specifier + ' incorrectly searched extensions or indexes');
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
