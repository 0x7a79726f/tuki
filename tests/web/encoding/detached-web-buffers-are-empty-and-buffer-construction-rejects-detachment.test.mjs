// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer } from 'buffer';

test('detached web buffers are empty and buffer construction rejects detachment', async () => {
    const ab = new ArrayBuffer(4);
    const view = new Uint8Array(ab);

    ab.transfer();

    equal(new TextDecoder().decode(ab), '');
    equal(new TextDecoder().decode(view), '');
    equal(new TextEncoder().encodeInto('a', view).written, 0);

    for (const operation of [() => Buffer.from(ab)]) {
        let threw = false;

        try {
            operation();
        } catch (error) {
            threw = error instanceof TypeError;
        }

        assert(threw);
    }

    equal(new TextDecoder().decode(new Uint8Array(0)), '');
    equal(new TextDecoder().decode(new Uint8Array(new ArrayBuffer(1), 1, 0)), '');
});
