import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

function withDirectory(run) {
    const directory = fs.mkdtempSync('tuki-fs-attributes-');

    return Promise.resolve(run(directory)).finally(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });
}

test('utimes and lutimes set times through sync, callback and promise forms', () =>
    withDirectory(async (directory) => {
        const file = path.join(directory, 'file');
        fs.writeFileSync(file, '');

        fs.utimesSync(file, 1000, new Date(2000 * 1000));
        equal(fs.statSync(file).mtimeMs, 2000 * 1000);
        equal(fs.statSync(file).atimeMs, 1000 * 1000);

        await new Promise((resolve, reject) => {
            fs.utimes(file, '3000', 4000.5, (error) => (error ? reject(error) : resolve()));
        });
        equal(fs.statSync(file).mtimeMs, 4000.5 * 1000);

        await fsp.utimes(file, 5000, 6000);
        equal(fs.statSync(file).mtimeMs, 6000 * 1000);

        if (process.platform !== 'win32') {
            const link = path.join(directory, 'link');
            fs.symlinkSync(file, link);
            await fsp.lutimes(link, 7000, 8000);
            equal(fs.lstatSync(link).mtimeMs, 8000 * 1000);
            equal(fs.statSync(file).mtimeMs, 6000 * 1000);
        }

        assertThrows(() => fs.utimesSync(path.join(directory, 'missing'), 1, 2), {
            code: 'ENOENT',
            syscall: 'utime',
        });
        await assertRejects(() => fsp.lutimes(path.join(directory, 'missing'), 1, 2), {
            code: 'ENOENT',
            syscall: 'lutime',
        });
        assertThrows(() => fs.utimesSync(file, NaN, 1), {
            code: 'ERR_INVALID_ARG_TYPE',
            message:
                'The "time" argument must be an instance of Date or an Time in seconds. ' +
                'Received type number (NaN)',
        });
        assertThrows(() => fs.utimes(file, 1, 2), { code: 'ERR_INVALID_ARG_TYPE' });
    }));

test('_toUnixTimestamp converts like Node', () => {
    equal(fs._toUnixTimestamp('12'), 12);
    equal(fs._toUnixTimestamp(new Date(5000)), 5);
    assert(fs._toUnixTimestamp(-1) > 1e9, 'negative times mean now');
    assertThrows(() => fs._toUnixTimestamp({}), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('chown and lchown keep ids with -1 and validate ranges', () =>
    withDirectory(async (directory) => {
        const file = path.join(directory, 'file');
        fs.writeFileSync(file, '');

        fs.chownSync(file, -1, -1);
        await fsp.chown(file, -1, -1);
        await fsp.lchown(file, -1, -1);
        await new Promise((resolve, reject) => {
            fs.lchown(file, -1, -1, (error) => (error ? reject(error) : resolve()));
        });

        if (process.platform !== 'win32') {
            const { uid, gid } = fs.statSync(file);
            fs.chownSync(file, uid, gid);
            assertThrows(() => fs.chownSync(path.join(directory, 'missing'), uid, gid), {
                code: 'ENOENT',
                syscall: 'chown',
            });
        }

        assertThrows(() => fs.chownSync(file, -2, 0), { code: 'ERR_OUT_OF_RANGE' });
        assertThrows(() => fs.chownSync(file, 0, 2 ** 32), { code: 'ERR_OUT_OF_RANGE' });
        assertThrows(() => fs.chownSync(file, '0', 0), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => fs.chown(file, 0, 0), { code: 'ERR_INVALID_ARG_TYPE' });
    }));

test('lchmod exists only on macOS, and the promise version rejects elsewhere', async () => {
    const available = process.platform === 'darwin';

    equal(typeof fs.lchmod === 'function', available);
    equal(typeof fs.lchmodSync === 'function', available);
    equal(typeof fsp.lchmod, 'function');

    if (!available) {
        await assertRejects(() => fsp.lchmod('missing', 0o644), {
            code: 'ERR_METHOD_NOT_IMPLEMENTED',
            message: 'The lchmod() method is not implemented',
        });
    }
});

test('close accepts a missing callback and positions accept -1 and bigints', () =>
    withDirectory(async (directory) => {
        const file = path.join(directory, 'file');
        fs.writeFileSync(file, 'abc');

        const fd = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(2);
        equal(fs.readSync(fd, buffer, 0, 2, 1n), 2);
        equal(buffer.toString(), 'bc');
        equal(fs.readSync(fd, buffer, 0, 1, -1), 1);
        assertThrows(() => fs.readSync(fd, buffer, 0, 1, -2), {
            code: 'ERR_OUT_OF_RANGE',
            message:
                'The value of "position" is out of range. It must be >= -1 && ' +
                '<= 9007199254740991. Received -2',
        });
        assertThrows(() => fs.readSync(fd, buffer, 0, 1, 'x'), {
            code: 'ERR_INVALID_ARG_TYPE',
            message:
                'The "position" argument must be of type bigint or integer. ' +
                "Received type string ('x')",
        });
        assertThrows(() => fs.close(fd, null), { code: 'ERR_INVALID_ARG_TYPE' });
        fs.close(fd);
        assertThrows(() => fs.closeSync(-1), {
            code: 'ERR_OUT_OF_RANGE',
            message:
                'The value of "fd" is out of range. It must be >= 0 && <= 2147483647. Received -1',
        });
    }));
