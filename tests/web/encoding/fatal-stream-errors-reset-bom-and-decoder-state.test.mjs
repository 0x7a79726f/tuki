// META: {"runtimes":["tuki","node","generic"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('fatal stream errors reset bom and decoder state', async () => {
    const d = new TextDecoder('utf8', { fatal: true });
    let threw = false;

    try {
        d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 255]), { stream: true });
    } catch {
        threw = true;
    }

    assert(threw);
    equal(d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 65]), { stream: true }), 'A');
    equal(d.decode(), '');
});
