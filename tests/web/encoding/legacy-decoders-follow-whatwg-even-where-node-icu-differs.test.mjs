// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('legacy decoders follow whatwg even where node icu differs', async () => {
    equal(new TextDecoder('shift_jis').decode(new Uint8Array([0x80])), '\x80');
    equal(new TextDecoder('big5').decode(new Uint8Array([0x80, 0xff])), '\ufffd\ufffd');
    equal(new TextDecoder('euc-jp').decode(new Uint8Array([0x80, 0x81])), '\ufffd\ufffd');
    equal(new TextDecoder('euc-kr').decode(new Uint8Array([0x80, 0x81])), '\ufffd\ufffd');
    equal(
        new TextDecoder('x-user-defined').decode(new Uint8Array([0x7f, 0x80, 0xff])),
        '\x7f\uf780\uf7ff',
    );
});
