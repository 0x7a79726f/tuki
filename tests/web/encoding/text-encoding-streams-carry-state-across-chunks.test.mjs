// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

async function transform(stream, chunks) {
    const writer = stream.writable.getWriter();
    const output = [];
    const reading = (async () => {
        for await (const chunk of stream.readable) {
            output.push(chunk);
        }
    })();

    for (const chunk of chunks) {
        writer.write(chunk);
    }

    writer.close();
    await reading;

    return output;
}

function bytes(chunks) {
    return chunks.map((chunk) => [...chunk]);
}

test('TextEncoderStream pairs surrogates split between chunks', async () => {
    // U+1F4A9 is 💩.
    const output = await transform(new TextEncoderStream(), ['a\ud83d', '\udca9b', '', 'c']);

    assertEquals(bytes(output), [[0x61], [0xf0, 0x9f, 0x92, 0xa9, 0x62], [0x63]]);
    equal(output[0] instanceof Uint8Array, true);
});

test('TextEncoderStream replaces unpaired surrogates, including one left at the end', async () => {
    const output = await transform(new TextEncoderStream(), ['\ud83d', 'x', '\udca9', '\ud83d']);

    assertEquals(bytes(output), [
        [0xef, 0xbf, 0xbd, 0x78],
        [0xef, 0xbf, 0xbd],
        [0xef, 0xbf, 0xbd],
    ]);
});

test('TextEncoderStream converts chunks to strings', async () => {
    const output = await transform(new TextEncoderStream(), [1, null, { toString: () => 'z' }]);

    assertEquals(bytes(output), [[0x31], [0x6e, 0x75, 0x6c, 0x6c], [0x7a]]);
});

test('TextDecoderStream keeps decoder state between chunks and flushes at the end', async () => {
    const output = await transform(new TextDecoderStream(), [
        new Uint8Array([0xef, 0xbb]),
        new Uint8Array([0xbf, 0x61, 0xf0, 0x9f]),
        new Uint8Array([0x92, 0xa9, 0xe2]),
    ]);

    // The BOM is removed, the split character is joined, and the incomplete end becomes
    // U+FFFD when the stream closes.
    assertEquals(output, ['a', '\u{1f4a9}', '�']);
});

test('TextDecoderStream accepts any buffer source and applies its options', async () => {
    const data = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);
    const output = await transform(new TextDecoderStream('utf-8', { ignoreBOM: true }), [
        data.buffer,
        new DataView(new Uint8Array([0x21]).buffer),
    ]);

    assertEquals(output, ['﻿hi', '!']);

    const latin1 = new TextDecoderStream('latin1');

    equal(latin1.encoding, 'windows-1252');
    equal(latin1.fatal, false);
    equal(latin1.ignoreBOM, false);
    assertThrows(() => new TextDecoderStream('not an encoding'), RangeError);
});

test('fatal TextDecoderStream errors both sides on invalid input', async () => {
    const decoder = new TextDecoderStream('utf-8', { fatal: true });
    const writer = decoder.writable.getWriter();
    const reader = decoder.readable.getReader();

    // The transform starts with backpressure, so the write waits for this read.
    const read = reader.read();
    const write = writer.write(new Uint8Array([0xff]));

    await assertRejects(write, TypeError);
    await assertRejects(read, TypeError);
    await assertRejects(writer.closed, TypeError);
});

test('fatal TextDecoderStream rejects an incomplete sequence at close', async () => {
    const decoder = new TextDecoderStream('utf-8', { fatal: true });
    const writer = decoder.writable.getWriter();
    const reader = decoder.readable.getReader();
    const read = reader.read();

    await writer.write(new Uint8Array([0xe2, 0x82]));

    const close = writer.close();

    await assertRejects(close, TypeError);
    await assertRejects(read, TypeError);
});
