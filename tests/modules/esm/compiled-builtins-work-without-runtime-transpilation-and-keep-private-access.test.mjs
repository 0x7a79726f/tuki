// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer } from 'node:buffer';
import { setImmediate as immediate } from 'timers/promises';

test('compiled builtins work without runtime transpilation and keep private access', async () => {
    equal(Buffer.from('compiled').toString(), 'compiled');
    equal(await immediate(42), 42);
    equal(await import('buffer'), await import('node:buffer'));

    for (const name of ['tuki:core/ops', 'tuki:core/encoding', 'tuki:core/primordials']) {
        let denied = false;

        try {
            await import(name);
        } catch {
            denied = true;
        }

        assert(denied, name);
    }
});
