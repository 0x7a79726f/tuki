// META: {"runtimes":["tuki"]}
import fs, { promises, Stats, Dirent } from 'node:fs';
import fsp from 'node:fs/promises';
import {
    test,
    assert,
    assertStrictEquals,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

test('path operations share the synchronous, callback and promise contracts', async () => {
    const root = fs.mkdtempSync('tuki-fs-');
    const directory = root + '/nested';
    const file = directory + '/data';
    const renamed = directory + '/renamed';

    try {
        assertStrictEquals(fs.promises, promises);
        assertStrictEquals(fsp.stat, promises.stat);
        assertStrictEquals(fs.existsSync(file), false);
        assertStrictEquals(await fsp.mkdir(directory, { recursive: true }), directory);
        assertStrictEquals(fs.mkdirSync(directory, { recursive: true }), undefined);
        fs.writeFileSync(file, 'a');
        await fsp.appendFile(file, 'b');
        await new Promise((resolve, reject) => {
            fs.appendFile(file, 'c', (error) => (error ? reject(error) : resolve()));
        });
        assertStrictEquals(fs.readFileSync(file, 'utf8'), 'abc');
        const info = await fsp.stat(file);
        assert(info instanceof Stats);
        assert(info.isFile());
        assertStrictEquals(info.size, 3);
        assert(info.mtime instanceof Date);
        assert(fs.statSync(directory).isDirectory());

        const entries = fs.readdirSync(directory, { withFileTypes: true });
        assertStrictEquals(entries.length, 1);
        assert(entries[0] instanceof Dirent);
        assertStrictEquals(entries[0].name, 'data');
        assert(entries[0].isFile());
        assertStrictEquals(entries[0].parentPath, directory);
        assertStrictEquals(fs.readdirSync(directory)[0], 'data');

        fs.copyFileSync(file, file);
        assertStrictEquals(fs.readFileSync(file, 'utf8'), 'abc');
        await fsp.copyFile(file, renamed);
        await assertRejects(() => fsp.copyFile(file, renamed, fs.constants.COPYFILE_EXCL), {
            code: 'EEXIST',
        });
        await fsp.truncate(renamed, 2);
        assertStrictEquals(fs.readFileSync(renamed, 'utf8'), 'ab');
        fs.unlinkSync(file);
        fs.renameSync(renamed, file);
        await fsp.access(file);
        assert(await new Promise((resolve) => fs.exists(file, resolve)));
        assertThrows(() => fs.statSync(renamed), { code: 'ENOENT' });
        assertStrictEquals(fs.statSync(renamed, { throwIfNoEntry: false }), undefined);
        await assertRejects(() => fsp.stat(renamed), { code: 'ENOENT' });
        await assertRejects(() => fsp.stat(1), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => fs.unlink(file, undefined), TypeError);
        assert(fs.existsSync(file));
    } finally {
        await fsp.rm(root, { recursive: true, force: true });
    }

    assertStrictEquals(fs.existsSync(root), false);
    await fsp.rm(root, { force: true });
});
