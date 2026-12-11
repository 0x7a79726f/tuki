// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('lazily loaded buffer does not use mutable array iteration', async () => {
    Array.prototype[Symbol.iterator] = () => {
        throw new Error('mutated array iterator');
    };

    const { Buffer } = await import('buffer');

    equal(Buffer.from('safe').toString(), 'safe');
    equal(Buffer.alloc(4).readUInt32BE(), 0);
});
