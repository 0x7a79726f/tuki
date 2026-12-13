import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import buffer, { Blob, File, Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

test('buffer exports the actual global Blob and File constructors', async () => {
    const require = createRequire(import.meta.url);
    for (const mod of [buffer, require('node:buffer'), require('buffer')]) {
        equal(mod.Blob, globalThis.Blob);
        equal(mod.File, globalThis.File);
    }
    equal(Blob, globalThis.Blob);
    equal(File, globalThis.File);
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const file = new File([blob], 'test.txt', { type: 'text/plain' });
    assert(blob instanceof Blob);
    assert(file instanceof File);
    assert(file instanceof Blob);
    equal(file.size, 5);
    equal(file.name, 'test.txt');
    equal(await file.text(), 'hello');
    equal(await blob.text(), 'hello');
    equal(Buffer.from(await blob.arrayBuffer()).toString(), 'hello');
    // The instanceof check used by Undici must accept non-Blob bodies too.
    equal(Buffer.from('{"ok":true}') instanceof Blob, false);
    equal('text' instanceof Blob, false);
    equal(undefined instanceof Blob, false);
});
