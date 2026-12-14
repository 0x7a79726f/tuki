import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

function temporaryTree() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-fs-errors-')));
    const directory = path.join(root, 'dir');
    const file = path.join(root, 'file');

    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'inner'), 'x');
    fs.writeFileSync(file, 'data');

    return { root, directory, file, missing: path.join(root, 'missing') };
}

function caught(operation) {
    try {
        operation();
    } catch (error) {
        return error;
    }

    throw new Error('Expected the operation to throw');
}

function callbackError(operation) {
    return new Promise((resolve) => {
        operation((error) => resolve(error));
    });
}

function assertUvError(error, code, syscall, target, dest) {
    let message = `${code}: `;

    assert(error instanceof Error);
    equal(error.name, 'Error');
    equal(error.code, code);
    equal(error.syscall, syscall);
    equal(typeof error.errno, 'number');
    assert(error.errno < 0);
    assert(error.message.startsWith(message), error.message);

    message = `, ${syscall}`;

    if (target !== undefined) {
        message += ` '${target}'`;
    }

    if (dest !== undefined) {
        message += ` -> '${dest}'`;
    }

    assert(error.message.endsWith(message), error.message);
    equal(error.path, target);
    equal(error.dest, dest);
    assertEquals(
        Object.keys(error),
        ['errno', 'code', 'syscall', 'path', 'dest'].filter((key) => error[key] !== undefined),
    );
}

test('system errors carry Node syscall names and paths in every form', async () => {
    const { root, directory, file, missing } = temporaryTree();
    const copy = path.join(root, 'copy');

    try {
        assertUvError(
            caught(() => fs.statSync(missing)),
            'ENOENT',
            'stat',
            missing,
        );
        assertUvError(
            caught(() => fs.lstatSync(missing)),
            'ENOENT',
            'lstat',
            missing,
        );
        assertUvError(
            caught(() => fs.readdirSync(file)),
            'ENOTDIR',
            'scandir',
            file,
        );
        assertUvError(
            caught(() => fs.mkdirSync(directory)),
            'EEXIST',
            'mkdir',
            directory,
        );
        assertUvError(
            caught(() => fs.mkdirSync(path.join(file, 'a'), { recursive: true })),
            'ENOTDIR',
            'mkdir',
            path.join(file, 'a'),
        );
        assertUvError(
            caught(() => fs.accessSync(missing)),
            'ENOENT',
            'access',
            missing,
        );
        assertUvError(
            caught(() => fs.renameSync(missing, file)),
            'ENOENT',
            'rename',
            missing,
            file,
        );
        assertUvError(
            caught(() => fs.copyFileSync(file, file, fs.constants.COPYFILE_EXCL)),
            'EEXIST',
            'copyfile',
            file,
            file,
        );
        assertUvError(
            caught(() => fs.symlinkSync(file, file)),
            'EEXIST',
            'symlink',
            file,
            file,
        );
        assertUvError(
            caught(() => fs.rmdirSync(directory)),
            'ENOTEMPTY',
            'rmdir',
            directory,
        );
        assertUvError(
            caught(() => fs.rmSync(missing)),
            'ENOENT',
            'lstat',
            missing,
        );
        assertUvError(
            caught(() => fs.truncateSync(missing)),
            'ENOENT',
            'open',
            missing,
        );
        assertUvError(
            caught(() => fs.readFileSync(missing)),
            'ENOENT',
            'open',
            missing,
        );
        assertUvError(
            caught(() => fs.readFileSync(directory)),
            'EISDIR',
            'read',
        );
        assertUvError(
            caught(() => fs.writeFileSync(directory, 'x')),
            'EISDIR',
            'open',
            directory,
        );
        assertUvError(
            caught(() => fs.appendFileSync(path.join(missing, 'a'), 'x')),
            'ENOENT',
            'open',
            path.join(missing, 'a'),
        );
        assertUvError(
            caught(() => fs.mkdtempSync(path.join(missing, 'x'))),
            'ENOENT',
            'mkdtemp',
            path.join(missing, 'xXXXXXX'),
        );

        assertUvError(await assertRejects(() => fsp.stat(missing)), 'ENOENT', 'stat', missing);
        assertUvError(await assertRejects(() => fsp.readFile(directory)), 'EISDIR', 'read');
        assertUvError(
            await assertRejects(() => fsp.copyFile(missing, copy)),
            'ENOENT',
            'copyfile',
            missing,
            copy,
        );
        assertUvError(
            await callbackError((callback) => fs.stat(missing, callback)),
            'ENOENT',
            'stat',
            missing,
        );
        assertUvError(
            await callbackError((callback) => fs.readFile(missing, callback)),
            'ENOENT',
            'open',
            missing,
        );
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('realpath reports lstat from JavaScript forms and realpath from native forms', async () => {
    const { root, missing } = temporaryTree();
    const target = path.join(missing, 'a');

    try {
        assertUvError(
            caught(() => fs.realpathSync(target)),
            'ENOENT',
            'lstat',
            missing,
        );
        assertUvError(
            await callbackError((callback) => fs.realpath(target, callback)),
            'ENOENT',
            'lstat',
            missing,
        );
        assertUvError(
            caught(() => fs.realpathSync.native(target)),
            'ENOENT',
            'realpath',
            target,
        );
        assertUvError(
            await callbackError((callback) => fs.realpath.native(target, callback)),
            'ENOENT',
            'realpath',
            target,
        );
        assertUvError(
            await assertRejects(() => fsp.realpath(target)),
            'ENOENT',
            'realpath',
            target,
        );
        equal(fs.realpathSync.native.name, '');
        // The temporary directory may contain Windows 8.3 short names. Only the native forms,
        // which include the promise form, expand them.
        const real = fs.realpathSync.native(root);
        equal(fs.realpathSync(root), root);
        equal(await fsp.realpath(root), real);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('removing a directory without recursive throws ERR_FS_EISDIR', async () => {
    const { root, directory } = temporaryTree();

    try {
        for (const error of [
            caught(() => fs.rmSync(directory)),
            await assertRejects(() => fsp.rm(directory)),
            await callbackError((callback) => fs.rm(directory, callback)),
        ]) {
            equal(error.name, 'SystemError');
            equal(error.code, 'ERR_FS_EISDIR');
            equal(error.errno, 21);
            equal(error.syscall, 'rm');
            equal(error.path, directory);
            equal(
                error.message,
                `Path is a directory: rm returned EISDIR (is a directory) ${directory}`,
            );
            equal(error.toString(), `SystemError [ERR_FS_EISDIR]: ${error.message}`);
            assertEquals(Object.keys(error), ['code', 'info', 'errno', 'syscall', 'path']);
            assertEquals(error.info, {
                code: 'EISDIR',
                message: 'is a directory',
                path: directory,
                syscall: 'rm',
                errno: 21,
            });
        }

        fs.rmdirSync(directory, { recursive: true });
        equal(fs.existsSync(directory), false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('arguments are validated with Node messages and codes', async () => {
    const { root, file, missing } = temporaryTree();
    const pathType = 'The "path" argument must be of type string or an instance of Buffer or URL.';

    try {
        assertThrows(() => fs.statSync(1), {
            name: 'TypeError',
            code: 'ERR_INVALID_ARG_TYPE',
            message: `${pathType} Received type number (1)`,
        });
        assertThrows(() => fs.statSync({}), {
            code: 'ERR_INVALID_ARG_TYPE',
            message: `${pathType} Received an instance of Object`,
        });
        assertThrows(() => fs.statSync('a\u0000b'), {
            code: 'ERR_INVALID_ARG_VALUE',
            message:
                "The argument 'path' must be a string, Uint8Array, or URL without null bytes. " +
                "Received 'a\\x00b'",
        });
        assertThrows(() => fs.mkdtempSync(5), {
            message:
                'The "prefix" argument must be of type string or an instance of Buffer or URL. ' +
                'Received type number (5)',
        });
        assertThrows(() => fs.stat('.'), {
            code: 'ERR_INVALID_ARG_TYPE',
            message: 'The "cb" argument must be of type function. Received undefined',
        });
        assertThrows(() => fs.exists('.'), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => fs.accessSync('.', 8), {
            name: 'RangeError',
            code: 'ERR_OUT_OF_RANGE',
            message: 'mode is out of range: >= 0 && <= 7',
        });
        assertThrows(() => fs.copyFileSync('a', 'b', '1'), {
            name: 'TypeError',
            code: 'ERR_INVALID_ARG_TYPE',
            message: 'mode must be int32 or null/undefined',
        });
        assertThrows(() => fs.mkdirSync(missing, { mode: 'abc' }), {
            code: 'ERR_INVALID_ARG_VALUE',
            message:
                "The property 'options.mode' must be a 32-bit unsigned integer or an octal " +
                "string. Received 'abc'",
        });
        assertThrows(() => fs.mkdirSync(missing, { mode: -1 }), {
            code: 'ERR_OUT_OF_RANGE',
            message:
                'The value of "options.mode" is out of range. It must be >= 0 && <= 4294967295. ' +
                'Received -1',
        });
        assertThrows(() => fs.mkdirSync(missing, { recursive: 'yes' }), {
            message:
                'The "options.recursive" property must be of type boolean. ' +
                "Received type string ('yes')",
        });
        assertThrows(() => fs.chmodSync(file), {
            message: 'The "mode" argument must be of type number. Received undefined',
        });
        assertThrows(() => fs.rmSync(missing, { force: 'x' }), {
            message: `The "options.force" property must be of type boolean. Received type string ('x')`,
        });
        assertThrows(() => fs.symlinkSync('a', 'b', 'bad'), {
            code: 'ERR_INVALID_ARG_VALUE',
            message:
                "The argument 'type' must be one of: 'dir', 'file', 'junction', null, " +
                "undefined. Received 'bad'",
        });
        assertThrows(() => fs.readdirSync('.', 5), {
            message:
                'The "options" argument must be one of type string or object. ' +
                'Received type number (5)',
        });
        assertThrows(() => fs.readFileSync(file, { encoding: 'nope' }), {
            code: 'ERR_INVALID_ARG_VALUE',
            message: "The argument 'encoding' is invalid encoding. Received 'nope'",
        });
        assertThrows(() => fs.writeFileSync(file, 5), {
            message:
                'The "data" argument must be of type string or an instance of Buffer, ' +
                'TypedArray, or DataView. Received type number (5)',
        });
        assertThrows(() => fs.writeFileSync(file, 'x', { flag: 'bad' }), {
            code: 'ERR_INVALID_ARG_VALUE',
            message: "The argument 'flags' is invalid. Received 'bad'",
        });

        await assertRejects(() => fsp.stat(5), { code: 'ERR_INVALID_ARG_TYPE' });
        await assertRejects(() => fsp.access('.', 8), { code: 'ERR_OUT_OF_RANGE' });
        equal(fs.readFileSync(file, 'utf8'), 'data');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('truncate opens the file before checking the length except with a callback', async () => {
    const { root, file, missing } = temporaryTree();
    const lengthType = `The "len" argument must be of type number. Received type string ('x')`;

    try {
        assertUvError(
            caught(() => fs.truncateSync(missing, 'x')),
            'ENOENT',
            'open',
            missing,
        );
        assertThrows(() => fs.truncateSync(file, 'x'), { message: lengthType });
        assertUvError(
            await assertRejects(() => fsp.truncate(missing, 'x')),
            'ENOENT',
            'open',
            missing,
        );
        await assertRejects(() => fsp.truncate(file, 'x'), { message: lengthType });
        assertThrows(() => fs.truncate(missing, 'x', () => {}), { message: lengthType });
        fs.truncateSync(file, 2);
        equal(fs.readFileSync(file, 'utf8'), 'da');
        await fsp.truncate(file, -1);
        equal(fs.readFileSync(file, 'utf8'), '');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('file flags and modes follow Node', async () => {
    const { root, file } = temporaryTree();

    try {
        assertUvError(
            caught(() => fs.writeFileSync(file, 'x', { flag: 'wx' })),
            'EEXIST',
            'open',
            file,
        );
        assertUvError(
            await assertRejects(() => fsp.writeFile(file, 'x', { flag: 'wx' })),
            'EEXIST',
            'open',
            file,
        );
        fs.appendFileSync(file, '!', { flag: 'w' });
        equal(fs.readFileSync(file, 'utf8'), '!');
        await fsp.appendFile(file, '?');
        equal(fs.readFileSync(file, { encoding: 'utf8', flag: 'a+' }), '!?');
        equal(fs.readFileSync(file, { flag: fs.constants.O_RDONLY }).length, 2);

        if (process.platform !== 'win32') {
            const created = path.join(root, 'created');

            // A umask only removes permission bits, so these survive common masks.
            fs.writeFileSync(created, '', { mode: 0o600 });
            equal(fs.statSync(created).mode & 0o777, 0o600);
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('Stats and Dirent have Node shapes', () => {
    const { root, directory, file, missing } = temporaryTree();
    const statsKeys = [
        'dev',
        'mode',
        'nlink',
        'uid',
        'gid',
        'rdev',
        'blksize',
        'ino',
        'size',
        'blocks',
        'atimeMs',
        'mtimeMs',
        'ctimeMs',
        'birthtimeMs',
    ];

    try {
        const stats = fs.statSync(file);

        assert(stats instanceof fs.Stats);
        assertEquals(Object.keys(stats), statsKeys);
        equal(stats.size, 4);
        assert(stats.isFile());
        assert(!stats.isDirectory());
        equal(Object.getOwnPropertyDescriptor(stats, 'mtime'), undefined);
        assert(stats.mtime instanceof Date);
        equal(stats.mtime.getTime(), Math.round(stats.mtimeMs));
        assert(Object.hasOwn(stats, 'mtime'));
        equal(fs.Stats.length, 14);

        const big = fs.statSync(file, { bigint: true });

        assertEquals(Object.keys(big), [
            ...statsKeys,
            'atimeNs',
            'mtimeNs',
            'ctimeNs',
            'birthtimeNs',
        ]);
        equal(big.size, 4n);
        equal(typeof big.mtimeNs, 'bigint');
        equal(big.mtimeMs, big.mtimeNs / 1_000_000n);
        assert(big.isFile());
        equal(fs.statSync(missing, { throwIfNoEntry: false }), undefined);
        equal(fs.statSync(path.join(file, 'x'), { throwIfNoEntry: false }), undefined);
        if (process.platform === 'win32') {
            // libuv translates ERROR_PATH_NOT_FOUND below a file to ENOENT on Windows.
            equal(fs.lstatSync(path.join(file, 'x'), { throwIfNoEntry: false }), undefined);
        } else {
            assertThrows(() => fs.lstatSync(path.join(file, 'x'), { throwIfNoEntry: false }), {
                code: 'ENOTDIR',
            });
        }

        const [entry] = fs.readdirSync(directory, { withFileTypes: true });

        assert(entry instanceof fs.Dirent);
        equal(entry.name, 'inner');
        equal(entry.parentPath, directory);
        assert(entry.isFile());
        equal('path' in entry, false);
        assertEquals(Object.keys(entry), ['name', 'parentPath']);
        equal(Object.getOwnPropertySymbols(entry).length, 1);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('readdir sorts on Unix and recursive forms keep their Node orders', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-fs-readdir-'));

    try {
        fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
        fs.writeFileSync(path.join(root, 'a', 'b', 'f'), '');
        fs.writeFileSync(path.join(root, 'z'), '');
        fs.symlinkSync('a', path.join(root, 'link'), 'dir');

        const sep = path.sep;
        const breadthFirst = [
            'a',
            'link',
            'z',
            `a${sep}b`,
            `link${sep}b`,
            `a${sep}b${sep}f`,
            `link${sep}b${sep}f`,
        ];

        if (process.platform !== 'win32') {
            assertEquals(fs.readdirSync(root), ['a', 'link', 'z']);
            assertEquals(fs.readdirSync(root, { recursive: true }), breadthFirst);
            assertEquals(
                await new Promise((resolve, reject) => {
                    fs.readdir(root, { recursive: true }, (error, names) =>
                        error ? reject(error) : resolve(names),
                    );
                }),
                breadthFirst,
            );
            assertEquals(await fsp.readdir(root, { recursive: true }), [
                'a',
                'link',
                'z',
                `link${sep}b`,
                `link${sep}b${sep}f`,
                `a${sep}b`,
                `a${sep}b${sep}f`,
            ]);
            assertEquals(
                fs
                    .readdirSync(root, { recursive: true, withFileTypes: true })
                    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name))),
                breadthFirst,
            );
            assertEquals(
                (await fsp.readdir(root, { recursive: true, withFileTypes: true })).map((entry) =>
                    path.relative(root, path.join(entry.parentPath, entry.name)),
                ),
                ['a', 'link', 'z', `a${sep}b`, `a${sep}b${sep}f`],
            );
        }

        const names = fs.readdirSync(root, 'buffer');

        assert(names.every((name) => Buffer.isBuffer(name)));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('constants and promises match Node descriptors', async () => {
    const constants = Object.getOwnPropertyDescriptor(fs, 'constants');
    const promises = Object.getOwnPropertyDescriptor(fs, 'promises');

    equal(Object.getPrototypeOf(fs.constants), null);
    equal(Object.isFrozen(fs.constants), false);
    equal(constants.writable, false);
    equal(constants.enumerable, true);
    equal(constants.configurable, false);
    equal(fsp.constants, fs.constants);
    equal(typeof promises.get, 'function');
    equal(promises.set, undefined);
    equal(promises.enumerable, true);
    equal(promises.configurable, true);
    equal(fs.constants.UV_DIRENT_BLOCK, 7);
    equal(fs.constants.COPYFILE_FICLONE_FORCE, 4);
    equal(fs.constants.F_OK, 0);

    if (process.platform !== 'win32') {
        equal(fs.constants.S_IFMT, 0o170000);
        equal(fs.constants.O_RDWR, 2);
    }
});
