// A namespace import, because Node has no getuid export on Windows.
import * as processModule from 'node:process';

const { default: process, chdir } = processModule;
import fs from 'node:fs';
import path from 'node:path';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('process.chdir changes the working directory and reports libuv errors', () => {
    const original = process.cwd();
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(original, 'tuki-chdir-')));

    try {
        equal(chdir, process.chdir);
        process.chdir(directory);
        equal(process.cwd(), directory);
        process.chdir('..');
        equal(process.cwd(), path.dirname(directory));

        assertThrows(() => process.chdir('does-not-exist'), {
            name: 'Error',
            code: 'ENOENT',
            syscall: 'chdir',
            path: process.cwd(),
            dest: 'does-not-exist',
            message: `ENOENT: no such file or directory, chdir '${process.cwd()}' -> 'does-not-exist'`,
        });
        assertThrows(() => process.chdir(), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => process.chdir({}), { code: 'ERR_INVALID_ARG_TYPE' });
    } finally {
        process.chdir(original);
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('process credential getters exist only on POSIX platforms', () => {
    if (process.platform === 'win32') {
        equal(process.getuid, undefined);
        equal(processModule.getuid, undefined);
        equal('getgroups' in process, false);
        return;
    }

    equal(processModule.getuid, process.getuid);
    for (const name of ['getuid', 'geteuid', 'getgid', 'getegid']) {
        const id = process[name]();
        assert(Number.isInteger(id) && id >= 0, name);
    }

    const groups = process.getgroups();
    assert(Array.isArray(groups), 'groups array');
    assert(groups.includes(process.getegid()), 'effective group is included');
});
