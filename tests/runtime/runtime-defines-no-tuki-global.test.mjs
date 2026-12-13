// META: {"runtimes":["tuki"]}
import { inspect } from 'node:util';
import { test, assert } from '../harness/mod.mjs';

test('runtime defines no Tuki global', () => {
    assert(!('Tuki' in globalThis));
    assert(Object.getOwnPropertyDescriptor(globalThis, 'Tuki') === undefined);

    // node:util still decides its default colors without the global.
    assert(typeof inspect('text') === 'string');
});
