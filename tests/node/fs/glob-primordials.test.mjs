// META: {"runtimes":["tuki"]}
import fs from 'node:fs';
import { test, assertEquals } from '../../harness/mod.mjs';

test('filesystem globs use captured collection and string operations', async () => {
    const root = fs.mkdtempSync('tuki-glob-intrinsics-');
    const originalGet = Map.prototype.get;
    const originalAdd = Set.prototype.add;
    const originalIterator = Array.prototype[Symbol.iterator];
    const originalExec = RegExp.prototype.exec;
    let sync;
    let async;

    try {
        fs.mkdirSync(root + '/sub');
        fs.writeFileSync(root + '/sub/one.js', 'data');

        const poisoned = () => {
            throw new Error('mutated intrinsic');
        };
        Map.prototype.get = poisoned;
        Set.prototype.add = poisoned;
        Array.prototype[Symbol.iterator] = poisoned;
        RegExp.prototype.exec = poisoned;

        sync = fs.globSync('**/@(one|two).js', { cwd: root, exclude: ['**/missing/**'] });
        async = [];
        for await (const entry of fs.promises.glob('**/@(one|two).js', { cwd: root })) {
            async.push(entry);
        }
    } finally {
        Map.prototype.get = originalGet;
        Set.prototype.add = originalAdd;
        Array.prototype[Symbol.iterator] = originalIterator;
        RegExp.prototype.exec = originalExec;
        fs.rmSync(root, { recursive: true, force: true });
    }

    const expected = process.platform === 'win32' ? 'sub\\one.js' : 'sub/one.js';
    assertEquals(sync, [expected]);
    assertEquals(async, [expected]);
});
