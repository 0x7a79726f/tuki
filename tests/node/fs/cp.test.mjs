import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

async function withTree(run) {
    const root = fs.mkdtempSync('tuki-fs-cp-');
    const source = path.join(root, 'source');

    fs.mkdirSync(path.join(source, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(source, 'a.txt'), 'a');
    fs.writeFileSync(path.join(source, 'nested', 'b.txt'), 'b');

    try {
        await run(root, source);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

function callbackCp(source, target, options) {
    return new Promise((resolve, reject) => {
        fs.cp(source, target, options, (error) => {
            if (error === null) {
                resolve();
            } else {
                reject(error);
            }
        });
    });
}

test('cp copies trees through sync, callback and promise forms', () =>
    withTree(async (root, source) => {
        const forms = [
            (target) => fs.cpSync(source, target, { recursive: true }),
            (target) => callbackCp(source, target, { recursive: true }),
            (target) => fsp.cp(source, target, { recursive: true }),
        ];

        for (let index = 0; index < forms.length; index++) {
            const target = path.join(root, `copy-${index}`, 'deep');
            await forms[index](target);
            equal(fs.readFileSync(path.join(target, 'a.txt'), 'utf8'), 'a');
            equal(fs.readFileSync(path.join(target, 'nested', 'b.txt'), 'utf8'), 'b');
        }
    }));

test('cp applies filters, force and errorOnExist', () =>
    withTree(async (root, source) => {
        const target = path.join(root, 'filtered');
        fs.cpSync(source, target, {
            recursive: true,
            filter: (from) => !from.endsWith('b.txt'),
        });
        equal(fs.existsSync(path.join(target, 'a.txt')), true);
        equal(fs.existsSync(path.join(target, 'nested', 'b.txt')), false);

        fs.writeFileSync(path.join(target, 'a.txt'), 'changed');
        fs.cpSync(source, target, { recursive: true, force: false });
        equal(fs.readFileSync(path.join(target, 'a.txt'), 'utf8'), 'changed');

        assertThrows(
            () => fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: true }),
            { code: 'ERR_FS_CP_EEXIST' },
        );
        await assertRejects(
            () => fsp.cp(source, target, { recursive: true, force: false, errorOnExist: true }),
            { code: 'ERR_FS_CP_EEXIST', name: 'SystemError' },
        );

        fs.cpSync(source, target, { recursive: true });
        equal(fs.readFileSync(path.join(target, 'a.txt'), 'utf8'), 'a');
        assertThrows(() => fs.cpSync(source, target, { filter: async () => true }), {
            code: 'ERR_INVALID_RETURN_VALUE',
        });
    }));

test('cp rejects invalid copies like Node', () =>
    withTree(async (root, source) => {
        assertThrows(() => fs.cpSync(source, path.join(root, 'plain')), {
            code: 'ERR_FS_EISDIR',
        });
        assertThrows(() => fs.cpSync(source, source, { recursive: true }), {
            code: 'ERR_FS_CP_EINVAL',
        });
        assertThrows(() => fs.cpSync(source, path.join(source, 'inside'), { recursive: true }), {
            code: 'ERR_FS_CP_EINVAL',
        });
        assertThrows(() => fs.cpSync(source, path.join(source, 'a.txt'), { recursive: true }), {
            code: 'ERR_FS_CP_DIR_TO_NON_DIR',
        });
        assertThrows(() => fs.cpSync(path.join(source, 'a.txt'), path.join(source, 'nested')), {
            code: 'ERR_FS_CP_NON_DIR_TO_DIR',
        });
        await assertRejects(
            () => fsp.cp(source, path.join(source, 'inside'), { recursive: true }),
            {
                code: 'ERR_FS_CP_EINVAL',
                name: 'SystemError',
            },
        );
        assertThrows(() => fs.cpSync(path.join(root, 'missing'), path.join(root, 'x')), {
            code: 'ENOENT',
        });
        assertThrows(() => fs.cpSync(source, root, { dereference: true, verbatimSymlinks: true }), {
            code: 'ERR_INCOMPATIBLE_OPTION_PAIR',
        });
        assertThrows(() => fs.cpSync(source, root, { recursive: 1 }), {
            code: 'ERR_INVALID_ARG_TYPE',
        });
        assertThrows(() => fs.cpSync(source, root, { mode: 8 }), { code: 'ERR_OUT_OF_RANGE' });
        assertThrows(() => fs.cp(source, root, {}), { code: 'ERR_INVALID_ARG_TYPE' });
        assert(typeof fs.cp === 'function' && typeof fsp.cp === 'function', 'exports');
    }));
