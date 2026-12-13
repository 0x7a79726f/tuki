// META: {"runtimes":["tuki","generic"]}
// Node 24 has no Blob.textStream(), formats object URLs as blob:nodedata:, does not clone
// File objects with structuredClone(), does not truncate lastModified, and throws on
// detached buffers.
import {
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('textStream() decodes UTF-8 across chunk boundaries and ignores the charset', async () => {
    const blob = new Blob(
        [new Uint8Array([0xef, 0xbb, 0xbf, 0xf0, 0x9f]), new Uint8Array([0x92, 0xa9, 0xe2])],
        { type: 'text/plain;charset=windows-1252' },
    );
    const chunks = [];

    for await (const chunk of blob.textStream()) {
        chunks.push(chunk);
    }

    equal(chunks.join(''), '\u{1f4a9}�');
    equal(typeof chunks[0], 'string');
});

test('object URLs are unique blob URLs with an opaque origin', () => {
    const blob = new Blob(['x']);
    const first = URL.createObjectURL(blob);
    const second = URL.createObjectURL(blob);

    equal(
        /^blob:null\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            first,
        ),
        true,
    );
    equal(first === second, false);
    equal(new URL(first).protocol, 'blob:');
    equal(typeof URL.createObjectURL(new File([], 'f')), 'string');
});

test('createObjectURL requires a Blob and revokeObjectURL ignores unknown URLs', () => {
    assertThrows(() => URL.createObjectURL('blob:null/x'), TypeError);
    assertThrows(() => URL.createObjectURL(), TypeError);
    assertThrows(() => URL.revokeObjectURL(), TypeError);

    const url = URL.createObjectURL(new Blob());

    equal(URL.revokeObjectURL(`${url}#fragment`), undefined);
    equal(URL.revokeObjectURL(url), undefined);
    equal(URL.revokeObjectURL('not a url'), undefined);
    equal(URL.revokeObjectURL('https://example.com/'), undefined);
});

test('URL statics are enumerable methods with Web IDL lengths', () => {
    const descriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');

    equal(descriptor.enumerable, true);
    equal(descriptor.writable, true);
    equal(URL.createObjectURL.length, 1);
    equal(URL.revokeObjectURL.length, 1);
});

test('structuredClone copies Blob and File objects', async () => {
    const blob = new Blob(['blob'], { type: 'text/plain' });
    const file = new File(['file'], 'name.txt', { type: 'a/b', lastModified: 7 });
    const copy = structuredClone({ blob, file, again: blob });

    equal(copy.blob === blob, false);
    equal(copy.again, copy.blob);
    equal(copy.blob instanceof Blob && !(copy.blob instanceof File), true);
    equal(copy.blob.type, 'text/plain');
    equal(await copy.blob.text(), 'blob');
    equal(copy.file instanceof File, true);
    assertEquals([copy.file.name, copy.file.type, copy.file.lastModified], ['name.txt', 'a/b', 7]);
    equal(await copy.file.text(), 'file');
});

test('cloning uses internal slots, not prototypes', async () => {
    const blob = new Blob(['slots']);

    Object.setPrototypeOf(blob, null);

    const copy = structuredClone(blob);

    equal(copy instanceof Blob, true);
    equal(await copy.text(), 'slots');

    // Without the internal slots, an object inheriting from Blob.prototype is ordinary.
    const ordinary = structuredClone(Object.create(Blob.prototype));

    equal(ordinary instanceof Blob, false);
});

test('File converts lastModified as a long long', () => {
    equal(new File([], 'x', { lastModified: -1.9 }).lastModified, -1);
    equal(new File([], 'x', { lastModified: 2 ** 53 + 2 }).lastModified, 2 ** 53 + 2);
});

test('detached buffers contribute no bytes', async () => {
    const buffer = new ArrayBuffer(4);
    const view = new Uint8Array(buffer, 1);

    structuredClone(buffer, { transfer: [buffer] });

    equal(new Blob([buffer, view, 'x']).size, 1);
});
