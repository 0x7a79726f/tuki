// META: {"runtimes":["tuki","node","generic"]}
import { test, assertEquals, assertStrictEquals as equal } from '../../harness/mod.mjs';

const decoder = new TextDecoder();

test('slice clamps relative positions and sets only the given type', async () => {
    const blob = new Blob(['abc', 'def', 'gh'], { type: 'text/plain' });

    equal(await blob.slice(2, 7).text(), 'cdefg');
    equal(await blob.slice(-3).text(), 'fgh');
    equal(await blob.slice(-100, -6).text(), 'ab');
    equal(await blob.slice(6, 2).text(), '');
    equal(await blob.slice(1, 1e20).text(), 'bcdefgh');
    equal(blob.slice().type, '');
    equal(blob.slice(0, 1, 'X/Y').type, 'x/y');
    equal(await blob.slice(1, 6).slice(1, -1).text(), 'cde');
});

test('slicing a File returns a Blob', () => {
    const slice = new File(['abc'], 'name').slice(1);

    equal(slice instanceof File, false);
    equal(slice instanceof Blob, true);
});

test('text() decodes UTF-8 and removes one byte order mark', async () => {
    const blob = new Blob([new Uint8Array([0xef, 0xbb]), new Uint8Array([0xbf, 0x61, 0xff])], {
        type: 'text/plain;charset=utf-16',
    });

    equal(await blob.text(), 'a�');
});

test('arrayBuffer() and bytes() return new copies', async () => {
    const blob = new Blob(['ab', 'cd']);
    const buffer = await blob.arrayBuffer();
    const bytes = await blob.bytes();

    equal(buffer instanceof ArrayBuffer, true);
    assertEquals([...new Uint8Array(buffer)], [97, 98, 99, 100]);
    equal(bytes instanceof Uint8Array, true);
    bytes[0] = 0;
    equal(await blob.text(), 'abcd');
});

test('stream() yields Uint8Array chunks and supports BYOB reads', async () => {
    const blob = new Blob(['hello ', 'world']);
    let text = '';

    for await (const chunk of blob.stream()) {
        equal(chunk instanceof Uint8Array, true);
        text += decoder.decode(chunk, { stream: true });
    }

    equal(text, 'hello world');

    const reader = blob.stream().getReader({ mode: 'byob' });
    const first = await reader.read(new Uint8Array(4));

    equal(decoder.decode(first.value), 'hell');

    let rest = '';

    while (true) {
        const { value, done } = await reader.read(new Uint8Array(4));

        if (done) {
            break;
        }

        rest += decoder.decode(value);
    }

    equal(rest, 'o world');
});

test('each stream() call reads the contents from the start', async () => {
    const blob = new Blob(['abc']);
    const first = blob.stream().getReader();

    await first.read();
    await first.cancel();
    equal(decoder.decode((await blob.stream().getReader().read()).value), 'abc');
});
