import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { Buffer } from 'buffer';

equal(Buffer.from('ok').toString(), 'ok');

for (const specifier of [
    'tuki:core/primordials',
    'tuki:encoding/ops',
    '#private',
    'tuki:missing',
    'node:missing',
]) {
    let failed = false;

    try {
        await import(specifier);
    } catch {
        failed = true;
    }

    assert(failed, specifier);

    try {
        import.meta.resolve(specifier);
        throw new Error('Private metadata resolution succeeded');
    } catch (error) {
        assert(error.message !== 'Private metadata resolution succeeded');
    }
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
