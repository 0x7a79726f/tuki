// META: {"runtimes":["tuki"]}
import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function recorder(log, name, value) {
    return {
        toString() {
            log.push(name);

            return value;
        },
    };
}

describe('TextDecoder', () => {
    test('converts the label before reading options in member order', () => {
        const log = [];
        const options = {
            get ignoreBOM() {
                log.push('ignoreBOM');

                return 1;
            },
            get fatal() {
                log.push('fatal');

                return '';
            },
        };
        const decoder = new TextDecoder(recorder(log, 'label', 'utf-16le'), options);

        assertEquals(log, ['label', 'fatal', 'ignoreBOM']);
        equal(decoder.encoding, 'utf-16le');
        equal(decoder.fatal, false);
        equal(decoder.ignoreBOM, true);
    });

    test('converts decode input before options', () => {
        const log = [];
        const options = {
            get stream() {
                log.push('stream');

                return false;
            },
        };

        assertThrows(() => new TextDecoder().decode('text', options), TypeError);
        assertEquals(log, []);
        equal(new TextDecoder().decode(new Uint8Array([65]), options), 'A');
        assertEquals(log, ['stream']);
    });

    test('accepts shared buffers and rejects resizable ones', () => {
        const shared = new SharedArrayBuffer(1);

        new Uint8Array(shared)[0] = 66;
        equal(new TextDecoder().decode(shared), 'B');
        equal(new TextDecoder().decode(new Uint8Array(shared)), 'B');

        const resizable = new ArrayBuffer(1, { maxByteLength: 2 });
        const growable = new SharedArrayBuffer(1, { maxByteLength: 2 });

        assertThrows(() => new TextDecoder().decode(resizable), TypeError);
        assertThrows(() => new TextDecoder().decode(new Uint8Array(resizable)), TypeError);
        assertThrows(() => new TextDecoder().decode(growable), TypeError);
    });

    test('checks brands on attributes', () => {
        for (const name of ['encoding', 'fatal', 'ignoreBOM']) {
            const getter = Object.getOwnPropertyDescriptor(TextDecoder.prototype, name).get;

            assertThrows(() => getter.call({}), TypeError);
            assertThrows(() => getter.call(new TextEncoder()), TypeError);
        }

        assertThrows(() => TextDecoder.prototype.decode.call(new TextEncoder()), TypeError);
    });
});

describe('TextEncoder', () => {
    test('encodeInto checks the argument count before converting arguments', () => {
        const log = [];

        assertThrows(() => new TextEncoder().encodeInto(recorder(log, 'source', 'a')), TypeError);
        assertEquals(log, []);
    });

    test('encodeInto converts the source before checking the destination', () => {
        const log = [];

        assertThrows(
            () => new TextEncoder().encodeInto(recorder(log, 'source', 'a'), new Int8Array(1)),
            TypeError,
        );
        assertEquals(log, ['source']);
    });

    test('encodeInto accepts shared destinations and rejects resizable ones', () => {
        const shared = new Uint8Array(new SharedArrayBuffer(2));

        assertEquals(new TextEncoder().encodeInto('hi', shared), { read: 2, written: 2 });
        equal(shared[1], 105);

        const resizable = new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 }));

        assertThrows(() => new TextEncoder().encodeInto('hi', resizable), TypeError);
    });

    test('encodes lone surrogates as replacement characters', () => {
        assertEquals(new TextEncoder().encode('\ud800'), new Uint8Array([0xef, 0xbf, 0xbd]));
        assertEquals(new TextEncoder().encodeInto('\udc00a', new Uint8Array(4)), {
            read: 2,
            written: 4,
        });
    });

    test('checks brands', () => {
        const getter = Object.getOwnPropertyDescriptor(TextEncoder.prototype, 'encoding').get;

        assertThrows(() => getter.call(new TextDecoder()), TypeError);
        assertThrows(() => TextEncoder.prototype.encode.call(new TextDecoder()), TypeError);
    });
});

describe('Base64 functions', () => {
    test('require an argument and convert it to a DOMString', () => {
        assertThrows(() => btoa(), TypeError);
        assertThrows(() => atob(), TypeError);
        assertThrows(() => btoa(Symbol()), TypeError);
        equal(btoa(undefined), 'dW5kZWZpbmVk');
        equal(atob(null), '\x9e\xe9e');
    });
});
