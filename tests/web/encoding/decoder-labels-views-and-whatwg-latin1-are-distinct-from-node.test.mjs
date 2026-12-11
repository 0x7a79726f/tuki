// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer } from 'buffer';

test('decoder labels views and whatwg latin1 are distinct from node', async () => {
    equal(new TextDecoder(' \tUtF-8\n').encoding, 'utf-8');
    equal(new TextDecoder('ascii').encoding, 'windows-1252');
    equal(new TextDecoder('latin1').decode(new Uint8Array([0x80])), '€');
    equal(Buffer.from([0x80]).toString('latin1'), '\x80');
    equal(Buffer.from([0xff]).toString('ascii'), '\x7f');

    const data = new Uint8Array([99, 65, 66, 99]);

    equal(new TextDecoder().decode(new DataView(data.buffer, 1, 2)), 'AB');
    equal(new TextDecoder().decode(new Uint16Array(data.buffer, 0, 2)), 'cABc');
    Object.defineProperty(data, 'byteOffset', { value: 10000 });

    equal(new TextDecoder().decode(data), 'cABc');

    const shared = new Uint8Array(new SharedArrayBuffer(2));

    shared.set([65, 66]);

    equal(new TextDecoder().decode(shared), 'AB');

    for (const label of [
        'not-encoding',
        'base64',
        'hex',
        'replacement',
        'iso-2022-cn',
        'utf-32',
        '\u00a0utf-8',
    ]) {
        let threw = false;

        try {
            new TextDecoder(label);
        } catch (error) {
            threw = error instanceof RangeError;
        }

        assert(threw, label);
    }

    equal(new TextDecoder('shift_jis').decode(new Uint8Array([0x82, 0xa0])), 'あ');
    equal(new TextDecoder('utf-16be').decode(new Uint8Array([0, 65])), 'A');
});
