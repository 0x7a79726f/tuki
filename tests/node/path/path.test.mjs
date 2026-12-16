import path, { posix, win32, join } from 'node:path';
import bare from 'path';
import posixModule from 'node:path/posix';
import win32Module from 'node:path/win32';
import {
    test,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
} from '../../harness/mod.mjs';

test('path variants share identities and support host-native resolution', () => {
    equal(path, bare);
    equal(posix, posixModule);
    equal(win32, win32Module);
    equal(posix.win32, win32);
    equal(win32.posix, posix);
    equal(path, process.platform === 'win32' ? win32 : posix);
    equal(path.join, join);
    equal(path.resolve(), process.cwd());
    equal(posix.sep, '/');
    equal(posix.delimiter, ':');
    equal(win32.sep, '\\');
    equal(win32.delimiter, ';');
});

test('POSIX paths retain Node lexical edge cases', () => {
    equal(posix.normalize('/foo//bar/../baz/'), '/foo/baz/');
    equal(posix.normalize(''), '.');
    equal(posix.normalize('../../a/../'), '../../');
    equal(posix.join('/a', '', 'b', '../c'), '/a/c');
    equal(posix.resolve('/a', 'b', '/c', '..', 'd'), '/d');
    equal(posix.relative('/a/b', '/a/c/d'), '../c/d');
    equal(posix.dirname('//a'), '//');
    equal(posix.basename('/a/file.txt', '.txt'), 'file');
    equal(posix.extname('/a/.gitignore'), '');
    equal(posix.extname('/a/file.'), '.');
    equal(posix.toNamespacedPath('/a'), '/a');
    equal(posix.isAbsolute('a/b'), false);
    equal(posix.isAbsolute('/a'), true);
    assertEquals(posix.parse('/a/file.tar.gz'), {
        root: '/',
        dir: '/a',
        base: 'file.tar.gz',
        ext: '.gz',
        name: 'file.tar',
    });
    equal(posix.format({ root: '/', name: 'file', ext: 'txt' }), '/file.txt');
});

test('Windows paths handle drive-relative paths, UNC shares and namespaces', () => {
    equal(win32.normalize('C:/a//b/../'), 'C:\\a\\');
    equal(win32.normalize('C:'), 'C:.');
    equal(win32.isAbsolute('C:relative'), false);
    equal(win32.isAbsolute('C:\\absolute'), true);
    equal(win32.join('//server', 'share'), '\\\\server\\share\\');
    equal(win32.resolve('C:\\a', 'b', '..', 'c'), 'C:\\a\\c');
    equal(win32.relative('C:\\A\\b', 'c:\\a\\c'), '..\\c');
    equal(win32.relative('C:\\a', 'D:\\b'), 'D:\\b');
    equal(win32.dirname('C:\\file.txt'), 'C:\\');
    equal(win32.basename('C:\\a\\file.txt', '.txt'), 'file');
    equal(win32.extname('C:\\a\\.gitignore'), '');
    equal(win32.toNamespacedPath('C:\\a'), '\\\\?\\C:\\a');
    equal(win32.toNamespacedPath('\\\\server\\share\\a'), '\\\\?\\UNC\\server\\share\\a');
    assertEquals(win32.parse('C:\\a\\file.txt'), {
        root: 'C:\\',
        dir: 'C:\\a',
        base: 'file.txt',
        ext: '.txt',
        name: 'file',
    });
    equal(win32.format({ dir: 'C:\\a', name: 'file', ext: '.txt' }), 'C:\\a\\file.txt');
});

test('path validates arguments and matches ordinary glob patterns', () => {
    for (const operation of [
        () => posix.join('a', 1),
        () => win32.basename('a', null),
        () => posix.normalize(null),
        () => win32.format([]),
        () => posix.matchesGlob('a', 1),
    ]) {
        assertThrows(operation, { code: 'ERR_INVALID_ARG_TYPE' });
    }
    equal(posix.matchesGlob('/foo/bar.js', '/foo/*.js'), true);
    equal(posix.matchesGlob('/foo/a/bar.js', '/foo/*.js'), false);
    equal(posix.matchesGlob('a/b/c.js', '**/*.js'), true);
    equal(posix.matchesGlob('a/.hidden.js', '**/*.js'), false);
    equal(posix.matchesGlob('a/file.ts', 'a/*.{js,ts}'), true);
    equal(posix.matchesGlob('a/b1.txt', 'a/b[0-9].txt'), true);
    equal(posix.matchesGlob('', '*'), false);
    equal(posix.matchesGlob('/a', '**'), true);
    equal(posix.matchesGlob('a', 'a/**'), false);
    equal(posix.matchesGlob('a/', 'a/**'), true);
    equal(posix.matchesGlob('a/./b', 'a/b'), true);
    equal(win32.matchesGlob('C:\\a\\b.js', 'C:\\**\\*.js'), true);
    equal(posix.matchesGlob('😀', '??'), true);
    equal(posix.matchesGlob('😀', '?'), false);
    equal(posix.matchesGlob('\ud800', '\ud801'), false);
    equal(posix.matchesGlob('z', '{x,{y,z}}'), true);
});

test('resolve reads the current directory through process.cwd()', () => {
    const originalCwd = process.cwd;

    try {
        process.cwd = () => '/overridden/cwd';
        equal(posix.resolve(), '/overridden/cwd');
        equal(posix.resolve('.'), '/overridden/cwd');
        equal(posix.resolve('child'), '/overridden/cwd/child');

        process.cwd = () => 'C:\\overridden\\cwd';
        equal(win32.resolve('child'), 'C:\\overridden\\cwd\\child');

        // Node falls back to a relative result when process.cwd() returns an empty string.
        process.cwd = () => '';
        equal(posix.resolve('.'), '.');
        equal(posix.resolve('a/b'), 'a/b');
    } finally {
        process.cwd = originalCwd;
    }
});
