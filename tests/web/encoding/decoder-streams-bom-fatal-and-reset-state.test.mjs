// META: {"runtimes":["tuki","node","generic"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('decoder streams bom fatal and reset state', async () => {
    const decoder = new TextDecoder();

    equal(decoder.decode(new Uint8Array([0xef]), { stream: true }), '');
    equal(decoder.decode(new Uint8Array([0xbb, 0xbf, 0xf0, 0x9f]), { stream: true }), '');
    equal(decoder.decode(new Uint8Array([0x92, 0xa9])), '💩');
    equal(decoder.decode(new Uint8Array([0xef, 0xbb, 0xbf, 65])), 'A');
    equal(
        new TextDecoder('utf8', { ignoreBOM: true }).decode(new Uint8Array([0xef, 0xbb, 0xbf])),
        '\ufeff',
    );

    equal(decoder.decode(new Uint8Array([0xe2]), { stream: true }), '');
    equal(decoder.decode(), '\ufffd');

    const fatal = new TextDecoder('utf8', { fatal: true });

    assert(fatal.fatal);
    assert(!fatal.ignoreBOM);

    let threw = false;

    try {
        fatal.decode(new Uint8Array([0xff]));
    } catch (error) {
        threw = error instanceof TypeError;
    }

    assert(threw);
    equal(fatal.decode(new Uint8Array([65])), 'A');

    const wide = new TextDecoder('utf-16le');

    equal(wide.decode(new Uint8Array([0xff]), { stream: true }), '');
    equal(wide.decode(new Uint8Array([0xfe, 0x3d, 0xd8]), { stream: true }), '');
    equal(wide.decode(new Uint8Array([0xa9, 0xdc])), '💩');
    equal(wide.decode(new Uint8Array([0])), '\ufffd');
});
