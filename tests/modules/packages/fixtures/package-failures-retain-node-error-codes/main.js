import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const [specifier, code] of [
    ['not-installed', 'ERR_MODULE_NOT_FOUND'],
    ['restricted/index.js', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    ['invalid', 'ERR_INVALID_PACKAGE_CONFIG'],
    ['target', 'ERR_INVALID_PACKAGE_TARGET'],
    ['#absent', 'ERR_PACKAGE_IMPORT_NOT_DEFINED'],
    ['#', 'ERR_INVALID_MODULE_SPECIFIER'],
]) {
    let caught;

    try {
        await import(specifier);
    } catch (error) {
        caught = error;
    }

    assert(caught, specifier);
    equal(caught.code, code);
    assert(caught.message.includes(specifier), caught.message);
    assert(caught.message.includes('main.js'), caught.message);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
