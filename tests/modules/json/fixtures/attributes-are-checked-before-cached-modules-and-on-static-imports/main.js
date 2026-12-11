import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
await import('./config.json', { with: { type: 'json' } });
await import('./module.mjs');

for (const [specifier, options, code] of [
    ['./config.json', undefined, 'ERR_IMPORT_ATTRIBUTE_MISSING'],
    ['./config.json', { with: { type: 'text' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
    ['./config.json', { with: { type: 'json', extra: 'x' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
    ['./module.mjs', { with: { type: 'json' } }, 'ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE'],
    ['./module.mjs', { with: { extra: 'x' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
]) {
    let caught;

    try {
        await import(specifier, options);
    } catch (error) {
        caught = error;
    }

    equal(caught.code, code);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
