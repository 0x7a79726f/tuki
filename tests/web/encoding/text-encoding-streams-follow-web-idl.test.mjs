// META: {"runtimes":["tuki","generic"]}
// Node 24 converts Symbol chunks with String() and reports [object Object] as the class
// string of TextDecoderStream, so it does not run this file.
import {
    test,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('TextEncoderStream errors on chunks that are not convertible to strings', async () => {
    const encoder = new TextEncoderStream();
    const writer = encoder.writable.getWriter();
    const read = encoder.readable.getReader().read();

    writer.write(Symbol('not a string')).catch(() => {});
    await assertRejects(read, TypeError);
});

test('encoding stream accessors check their receiver', () => {
    const encoding = Object.getOwnPropertyDescriptor(TextEncoderStream.prototype, 'encoding');
    const readable = Object.getOwnPropertyDescriptor(TextDecoderStream.prototype, 'readable');

    assertThrows(() => encoding.get.call({}), TypeError);
    assertThrows(() => readable.get.call(new TextEncoderStream()), TypeError);
    equal(Object.prototype.toString.call(new TextDecoderStream()), '[object TextDecoderStream]');
    equal(Object.prototype.toString.call(new TextEncoderStream()), '[object TextEncoderStream]');
});
