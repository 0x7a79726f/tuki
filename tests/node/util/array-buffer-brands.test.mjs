import { types } from 'node:util';
import { Buffer } from 'node:buffer';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

const buffer = new ArrayBuffer(4);
const shared = new SharedArrayBuffer(4);
const values = [
    ['ArrayBuffer', buffer, true, false],
    ['SharedArrayBuffer', shared, false, true],
    ['Uint8Array', new Uint8Array(buffer), false, false],
    ['DataView', new DataView(buffer), false, false],
    ['Buffer', Buffer.alloc(1), false, false],
    ['proxy of an ArrayBuffer', new Proxy(buffer, {}), false, false],
    ['object with the ArrayBuffer prototype', Object.create(ArrayBuffer.prototype), false, false],
    ['function', () => {}, false, false],
    ['null', null, false, false],
    ['undefined', undefined, false, false],
    ['number', 4, false, false],
];

test('array buffer brand checks reject views, proxies and primitives', () => {
    for (const [name, value, isArrayBuffer, isShared] of values) {
        equal(types.isArrayBuffer(value), isArrayBuffer, `isArrayBuffer(${name})`);
        equal(types.isSharedArrayBuffer(value), isShared, `isSharedArrayBuffer(${name})`);
        equal(
            types.isAnyArrayBuffer(value),
            isArrayBuffer || isShared,
            `isAnyArrayBuffer(${name})`,
        );
    }
});

test('web APIs accept buffers and views but reject proxies of buffers', () => {
    const decoder = new TextDecoder();

    equal(decoder.decode(new Uint8Array([104, 105]).buffer), 'hi');
    equal(decoder.decode(new DataView(new Uint8Array([104, 105]).buffer)), 'hi');

    let error;
    try {
        decoder.decode(new Proxy(new Uint8Array([104]).buffer, {}));
    } catch (caught) {
        error = caught;
    }
    equal(error instanceof TypeError, true);
});
