// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('web encoding validates brands and arguments', async () => {
    for (const operation of [
        () => TextEncoder(),
        () => TextDecoder(),
        () => TextEncoder.prototype.encode.call({}),
        () => TextDecoder.prototype.decode.call({}),
        () => new TextEncoder().encode(Symbol()),
        () => new TextDecoder(Symbol()),
        () => new TextDecoder('utf8', 1),
        () => new TextDecoder().decode(null),
        () => new TextDecoder().decode([], {}),
    ]) {
        let threw = false;

        try {
            operation();
        } catch (error) {
            threw = error instanceof TypeError;
        }

        assert(threw);
    }

    equal(new TextDecoder().decode(), '');
    equal(new TextDecoder().decode(new Uint8Array([65]), null), 'A');
    equal(new TextDecoder().decode(new TextEncoder().encode(null)), 'null');
    equal(typeof TextEncoderStream, 'undefined');
    equal(typeof TextDecoderStream, 'undefined');
});
