import fs, { glob, globSync } from 'node:fs';
import fsp, { glob as globAsync } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
    assertRejects,
} from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

async function collect(iterator) {
    const results = [];

    for await (const value of iterator) {
        results.push(value);
    }

    return results;
}

function callbackGlob(pattern, options) {
    return new Promise((resolve, reject) => {
        glob(pattern, options, (error, values) => {
            if (error) reject(error);
            else resolve(values);
        });
    });
}

function sorted(values) {
    return values.map((value) => value.replaceAll('\\', '/')).sort();
}

test('glob sync, callback and async iterators share matching and export identities', async () => {
    equal(fs.glob, glob);
    equal(fs.globSync, globSync);
    equal(fs.promises, fsp);
    equal(fsp.glob, globAsync);
    equal(require('fs').globSync, globSync);
    equal(require('fs/promises').glob, globAsync);

    const root = fs.mkdtempSync('tuki-glob-');

    try {
        for (const directory of ['a/deep', 'b', '.hidden']) {
            fs.mkdirSync(path.join(root, directory), { recursive: true });
        }

        for (const file of [
            'a/one.js',
            'a/two.ts',
            'a/.secret.js',
            'a/deep/three.js',
            'b/four.js',
            '.hidden/five.js',
            'café.js',
            'file1.txt',
            'file2.txt',
        ]) {
            fs.writeFileSync(path.join(root, file), 'data');
        }

        const cases = [
            ['**/*.js', ['a/deep/three.js', 'a/one.js', 'b/four.js', 'café.js']],
            ['a/*.{js,ts}', ['a/one.js', 'a/two.ts']],
            ['a/@(one|two).*', ['a/one.js', 'a/two.ts']],
            ['file{1..2}.txt', ['file1.txt', 'file2.txt']],
            ['[[:alpha:]]*.js', ['café.js']],
            ['a/**/.secret.js', ['a/.secret.js']],
            [['a/*.js', 'a/one.js'], ['a/one.js']],
            ['a/**/', ['a', 'a/deep']],
            ['missing/**/*', []],
            ['', []],
            [[], []],
        ];

        for (const [pattern, expected] of cases) {
            const options = { cwd: root };
            assertEquals(sorted(globSync(pattern, options)), expected, String(pattern));
            assertEquals(sorted(await collect(globAsync(pattern, options))), expected);
            assertEquals(sorted(await callbackGlob(pattern, options)), expected);
        }

        const exclude = { cwd: root, exclude: ['b/**', 'a/deep/**'] };
        assertEquals(sorted(globSync('**/*.js', exclude)), ['a/one.js', 'café.js']);
        assertEquals(sorted(await collect(globAsync('**/*.js', exclude))), ['a/one.js', 'café.js']);
        assertEquals(
            sorted(
                globSync('a/**/*', {
                    cwd: root,
                    exclude: (name) => name.endsWith('.ts'),
                }),
            ),
            ['a/deep', 'a/deep/three.js', 'a/one.js'],
        );

        const options = { cwd: root, withFileTypes: true };
        const entries = globSync('a/*.js', options);
        const asyncEntries = await collect(globAsync('a/*.js', options));
        for (const entry of [...entries, ...asyncEntries]) {
            assert(entry instanceof fs.Dirent);
            equal(entry.name, 'one.js');
            equal(path.resolve(entry.parentPath), path.resolve(root, 'a'));
            assert(entry.isFile());
        }

        assertEquals(sorted(globSync(path.resolve(root, 'a/*.js'))), [
            path.resolve(root, 'a/one.js').replaceAll('\\', '/'),
        ]);

        const iterator = globAsync('**', { cwd: root });
        assert(!(await iterator.next()).done);
        await iterator.return();
        equal((await iterator.next()).done, true);

        const [first, second] = await Promise.all([
            collect(globAsync('a/*.js', { cwd: root })),
            collect(globAsync('b/*.js', { cwd: root })),
        ]);
        assertEquals(first, [path.join('a', 'one.js')]);
        assertEquals(second, [path.join('b', 'four.js')]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('glob validates callbacks, patterns and options with Node error codes', async () => {
    assertThrows(() => glob(1, undefined, undefined), { code: 'ERR_INVALID_ARG_TYPE' });
    for (const [pattern, options] of [
        [1, undefined],
        [[1], undefined],
        [null, undefined],
        ['*', null],
        ['*', { followSymlinks: 1 }],
        ['*', { exclude: 'x' }],
        ['*', { exclude: [1] }],
    ]) {
        assertThrows(() => globSync(pattern, options), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => glob(pattern, options, () => {}), { code: 'ERR_INVALID_ARG_TYPE' });
        await assertRejects(() => collect(globAsync(pattern, options)), {
            code: 'ERR_INVALID_ARG_TYPE',
        });
    }
});

test('glob cwd errors preserve Node validation timing and messages', async () => {
    const expected = {
        code: 'ERR_INVALID_ARG_TYPE',
        message: 'The "paths[0]" argument must be of type string. Received type number (1)',
    };

    assertThrows(() => globSync('*', { cwd: 1 }), expected);
    await assertRejects(() => collect(globAsync('*', { cwd: 1 })), expected);
    await assertRejects(() => callbackGlob('*', { cwd: 1 }), expected);
    assertThrows(() => globSync('*', { exclude: 'x' }), {
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The "options.exclude" property must be of type function or string[]. ' +
            "Received type string ('x')",
    });
});

test('glob follows symlinks only as requested and stops filesystem cycles', async () => {
    if (process.platform === 'win32') return;

    const root = fs.mkdtempSync('tuki-glob-links-');

    try {
        fs.mkdirSync(path.join(root, 'dir'));
        fs.writeFileSync(path.join(root, 'dir/file.js'), 'data');
        fs.symlinkSync('dir', path.join(root, 'link'));
        fs.symlinkSync('..', path.join(root, 'dir/cycle'));
        fs.symlinkSync('missing', path.join(root, 'broken'));

        for (const followSymlinks of [false, true]) {
            const options = { cwd: root, followSymlinks };
            const expected = followSymlinks ? ['dir/file.js', 'link/file.js'] : ['dir/file.js'];
            assertEquals(sorted(globSync('**/*.js', options)), expected);
            assertEquals(sorted(await collect(globAsync('**/*.js', options))), expected);
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
