// META: {"runtimes":["tuki","node","generic"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('utf8 encoder handles surrogates and complete scalars', async () => {
    const encoder = new TextEncoder('ignored');

    equal(encoder.encoding, 'utf-8');
    equal(encoder.encode().length, 0);
    equal(
        [...encoder.encode('\ud800A\udc00💩')].join(','),
        '239,191,189,65,239,191,189,240,159,146,169',
    );

    for (let length = 0; length < 10; length++) {
        const backing = new Uint8Array(15).fill(99);
        const destination = new Uint8Array(backing.buffer, 2, length);
        const { read, written } = encoder.encodeInto('A💩é\ud800', destination);

        equal(
            [...destination.slice(0, written)].join(','),
            [...encoder.encode('A💩é\ud800'.slice(0, read))].join(','),
        );

        equal(backing[1], 99);
        equal(backing[2 + length], 99);
        assert(written <= length);
    }

    const shared = new Uint8Array(new SharedArrayBuffer(4));

    equal(encoder.encodeInto('💩', shared).written, 4);
    equal([...shared].join(','), '240,159,146,169');

    for (const bad of [new Uint16Array(4), new DataView(new ArrayBuffer(4)), [], null]) {
        let threw = false;

        try {
            encoder.encodeInto('test', bad);
        } catch (error) {
            threw = error instanceof TypeError;
        }

        assert(threw);
    }
});
