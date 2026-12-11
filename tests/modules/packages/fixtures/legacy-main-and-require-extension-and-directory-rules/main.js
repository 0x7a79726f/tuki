import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import legacy from 'legacy';

equal(legacy, 'legacy');

for (const [specifier, code] of [
    ['./relative', 'ERR_MODULE_NOT_FOUND'],
    ['./directory', 'ERR_UNSUPPORTED_DIR_IMPORT'],
]) {
    let caught;

    try {
        await import(specifier);
    } catch (error) {
        caught = error;
    }

    equal(caught.code, code);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
