import punycode, { encode, decode, toASCII, toUnicode, ucs2 } from 'node:punycode';
import { test, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';
test('RFC 3492 encoding and Unicode domain labels', () => {
    equal(encode('mañana'), 'maana-pta');
    equal(decode('maana-pta'), 'mañana');
    equal(toASCII('user@bücher.example'), 'user@xn--bcher-kva.example');
    equal(toUnicode('xn--bcher-kva.example'), 'bücher.example');
    assertEquals(ucs2.decode('𐐷'), [66615]);
    equal(ucs2.encode([66615]), '𐐷');
    equal(punycode.version, '2.1.0');
});
