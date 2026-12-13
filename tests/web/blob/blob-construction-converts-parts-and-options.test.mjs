// META: {"runtimes":["tuki","node","generic"]}
import {
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

test('parts are strings, buffer sources, and blobs, in order', async () => {
    const view = new Uint16Array([0x6261]);
    const blob = new Blob([
        'é',
        new Uint8Array([0x21]).buffer,
        new DataView(new Uint8Array([0x3f, 0x40]).buffer, 1),
        view,
        new Blob(['nested']),
        { toString: () => 'object' },
        42,
    ]);

    equal(blob.size, 2 + 1 + 1 + 2 + 6 + 6 + 2);
    equal(await blob.text(), 'é!@abnestedobject42');
});

test('lone surrogates become U+FFFD and endings convert only for native', async () => {
    const native = typeof process === 'object' && process.platform === 'win32' ? '\r\n' : '\n';

    equal(await new Blob(['\ud800']).text(), '�');
    equal(await new Blob(['a\r\nb\rc\n']).text(), 'a\r\nb\rc\n');
    equal(
        await new Blob(['a\r\nb\rc\n', new Uint8Array([13])], { endings: 'native' }).text(),
        `a${native}b${native}c${native}\r`,
    );
    assertThrows(() => new Blob([], { endings: 'unix' }), TypeError);
});

test('types are lowercased, or empty when they contain other characters', () => {
    equal(new Blob([], { type: 'Text/HTML; Charset=UTF-8' }).type, 'text/html; charset=utf-8');
    equal(new Blob([], { type: 'text/plainé' }).type, '');
    equal(new Blob([], { type: 'a\nb' }).type, '');
    equal(new Blob([], { type: 'İ' }).type, '');
});

test('buffer parts are copied after the options are converted', async () => {
    const bytes = new Uint8Array([0x61]);
    const blob = new Blob([bytes], {
        get type() {
            bytes[0] = 0x62;

            return '';
        },
    });

    bytes[0] = 0x63;
    equal(await blob.text(), 'b');
});

test('blobParts must be a sequence', () => {
    assertThrows(() => new Blob('abc'), TypeError);
    assertThrows(() => new Blob({}), TypeError);
    assertThrows(() => new Blob(null), TypeError);
    equal(new Blob(undefined).size, 0);
    equal(new Blob(new Set(['a', 'b'])).size, 2);
});

test('File adds a name and a lastModified time', async () => {
    const before = Date.now();
    const file = new File(['a', new Blob(['b'])], 'dir/name.txt', { type: 'TEXT/plain' });
    const dated = new File([], 'x', { lastModified: -1 });

    equal(file instanceof Blob, true);
    equal(file.name, 'dir/name.txt');
    equal(file.type, 'text/plain');
    equal(await file.text(), 'ab');
    equal(file.lastModified >= before && file.lastModified <= Date.now(), true);
    equal(dated.lastModified, -1);
    assertThrows(() => new File(['a']), TypeError);
    assertEquals(Object.getOwnPropertyNames(File.prototype).sort(), [
        'constructor',
        'lastModified',
        'name',
    ]);
});
