import fs, { Dir, Dirent } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

function createTree() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-opendir-'));

    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'f1'), '');
    fs.writeFileSync(path.join(root, 'a', 'f2'), '');
    fs.writeFileSync(path.join(root, 'a', 'b', 'f3'), '');

    return root;
}

function readAllSync(dir) {
    const entries = [];
    let dirent;

    while ((dirent = dir.readSync()) !== null) {
        entries.push(dirent);
    }

    return entries;
}

function describe(root, dirent) {
    const parent = path.relative(root, dirent.parentPath).split(path.sep).join('/') || '.';

    return `${parent}:${dirent.name}:${dirent.isDirectory()}`;
}

test('Dir has the shape of the Node.js class', () => {
    equal(typeof Dir, 'function');
    equal(fs.opendir.length, 3);
    equal(fs.opendirSync.length, 2);
    equal(fsp.opendir.length, 3);
    equal(Dir.prototype[Symbol.asyncIterator], Dir.prototype.entries);
    equal(typeof Dir.prototype[Symbol.dispose], 'function');
    equal(typeof Dir.prototype[Symbol.asyncDispose], 'function');
});

test('opendirSync reads entries in batches until the end', () => {
    const root = createTree();

    try {
        const dir = fs.opendirSync(root, { bufferSize: 1 });

        equal(dir.path, root);
        assert(dir instanceof Dir);

        const entries = readAllSync(dir);

        assert(entries.every((entry) => entry instanceof Dirent));
        equal(
            entries
                .map((entry) => describe(root, entry))
                .sort()
                .join(','),
            '.:a:true,.:f1:false',
        );
        equal(dir.readSync(), null);

        dir.closeSync();

        assertThrows(() => dir.readSync(), { code: 'ERR_DIR_CLOSED' });
        assertThrows(() => dir.closeSync(), { code: 'ERR_DIR_CLOSED' });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('recursive directories report each parent path', () => {
    const root = createTree();

    try {
        const dir = fs.opendirSync(root, { recursive: true });
        const entries = readAllSync(dir).map((entry) => describe(root, entry));

        dir.closeSync();

        equal(entries.sort().join(','), '.:a:true,.:f1:false,a/b:f3:false,a:b:true,a:f2:false');
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('asynchronous reads queue and reject synchronous work', async () => {
    const root = createTree();

    try {
        const dir = await fsp.opendir(root, { encoding: 'buffer' });
        const pending = dir.read();

        assertThrows(() => dir.readSync(), { code: 'ERR_DIR_CONCURRENT_OPERATION' });

        const first = await pending;
        const names = [first.name.toString()];

        assert(Buffer.isBuffer(first.name));

        for await (const entry of dir) {
            names.push(entry.name.toString());
        }

        equal(names.sort().join(','), 'a,f1');
        await assertRejects(() => dir.close(), { code: 'ERR_DIR_CLOSED' });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('callback forms deliver entries and close the handle', async () => {
    const root = createTree();

    try {
        const names = await new Promise((resolve, reject) => {
            fs.opendir(root, (openError, dir) => {
                if (openError) {
                    reject(openError);

                    return;
                }

                const found = [];
                const next = () => {
                    dir.read((readError, dirent) => {
                        if (readError) {
                            reject(readError);
                        } else if (dirent === null) {
                            dir.close((closeError) =>
                                closeError ? reject(closeError) : resolve(found),
                            );
                        } else {
                            found.push(dirent.name);
                            next();
                        }
                    });
                };

                next();
            });
        });

        equal(names.sort().join(','), 'a,f1');

        const disposed = fs.opendirSync(root);
        disposed[Symbol.dispose]();
        assertThrows(() => disposed.readSync(), { code: 'ERR_DIR_CLOSED' });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('opening failures report the opendir system call', async () => {
    const root = createTree();
    const missing = path.join(root, 'missing');
    const file = path.join(root, 'f1');

    try {
        const syncError = assertThrows(() => fs.opendirSync(missing));
        equal(syncError.code, 'ENOENT');
        equal(syncError.syscall, 'opendir');

        equal(assertThrows(() => fs.opendirSync(file)).code, 'ENOTDIR');

        const asyncError = await assertRejects(() => fsp.opendir(missing));
        equal(asyncError.code, 'ENOENT');
        equal(asyncError.syscall, 'opendir');
        equal(asyncError.path, missing);

        const rangeError = assertThrows(() => fs.opendirSync(root, { bufferSize: 0 }));
        equal(rangeError.code, 'ERR_OUT_OF_RANGE');
        assertThrows(() => fs.opendir(root), TypeError);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});
