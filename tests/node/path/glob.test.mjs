// Node.js v24.22.1 test/parallel/test-path-glob.js supplies the baseline cases.
import path from 'node:path';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const cases = [
    ['foo/bar/baz', 'foo/[bcr]ar/baz', true],
    ['foo/bar/baz', 'foo/[!bcr]ar/baz', false],
    ['foo/bar/baz', 'foo/[bc-r]ar/baz', true],
    ['foo/bar/baz', 'foo/*/!bar/*/baz', false],
    ['foo/bar1/baz', 'foo/bar[0-9]/baz', true],
    ['foo/bar5/baz', 'foo/bar[0-9]/baz', true],
    ['foo/barx/baz', 'foo/bar[a-z]/baz', true],
    ['foo/bar/baz/boo', 'foo/[bc-r]ar/baz/*', true],
    ['foo/bar/baz', 'foo/**', true],
    ['foo/bar/baz', '*', false],
    ['a3b', 'a{1..5}b', true],
    ['file02.txt', 'file{01..03}.txt', true],
    ['3', '{5..1..2}', true],
    ['d', '{a..e..2}', false],
    ['c', '{a..e..2}', true],
    ['b2', '{a,b}{1,2}', true],
    ['café', '[[:alpha:]]*', true],
    ['é', '[[:alpha:]]', true],
    ['5', '[[:digit:]]', true],
    ['😀', '?', false],
    ['😀', '??', true],
    ['\ud801', '[\ud800-\udfff]', true],
    ['x', '[z-a]', false],
    ['.git/config', '**/*', false],
    ['a/.secret', 'a/**', false],
    ['a/.secret', 'a/**/.secret', true],
    ['a/b/c', 'a/**/b/**/c', true],
    ['a/x/b/y/c', 'a/**/b/**/c', true],
    ['a/b/b/.c', 'a/**/b/**/.c', false],
    ['a', 'a/**', false],
    ['a/b/c/', 'a/**/c', true],
    ['a/../b', 'b', true],
    ['foo.js', '@(foo|bar).js', true],
    ['foofoo.js', '+(foo|bar).js', true],
    ['bar.js', '!(foo).js', true],
    ['foo.js', '!(foo).js', false],
    ['abb', '!(!(a))b', true],
    ['ab', '!(!(a))b', false],
    ['by', '@(!(a|b))y', false],
    ['xy', '@(!(a|b))y', true],
    ['aaa', '+(+(+(+(a))))', true],
    ['@(a)', '@(@(@(@(a))))', false],
    ['#comment', '#comment', true],
    ['!literal', '!literal', true],
    ['', '', true],
    ['x', '', false],
];

test('glob matching follows Node upstream cases and minimatch edge cases', () => {
    for (const [input, pattern, expected] of cases) {
        equal(path.posix.matchesGlob(input, pattern), expected, `${input} matches ${pattern}`);
        if (!input.includes('\\')) {
            equal(path.win32.matchesGlob(input.replaceAll('/', '\\'), pattern), expected);
        }
    }

    equal(path.posix.matchesGlob('cache/file', 'cache/**'), true);
    equal(path.win32.matchesGlob('cache\\file', 'cache/**'), true);
    equal(path.posix.matchesGlob('cache\\file', 'cache/**'), false);
    equal(path.win32.matchesGlob('C:\\a\\b.js', 'c:/**/*.js'), true);
    equal(path.win32.matchesGlob('\\\\server\\share\\x', '//server/share/*'), true);

    for (const invalid of [undefined, null, 1, {}, [], Symbol('pattern')]) {
        assertThrows(() => path.matchesGlob(invalid, '*'), { code: 'ERR_INVALID_ARG_TYPE' });
        assertThrows(() => path.matchesGlob('x', invalid), { code: 'ERR_INVALID_ARG_TYPE' });
    }

    assertThrows(() => path.matchesGlob('x', 'x'.repeat(65537)), TypeError);
});

test('glob cache eviction preserves results', () => {
    for (let i = 0; i < 300; i++) {
        equal(path.posix.matchesGlob(`a/x${i}.js`, `a/@(x${i}|y).js`), true);
    }
    equal(path.posix.matchesGlob('a/x0.js', 'a/@(x0|y).js'), true);
});
