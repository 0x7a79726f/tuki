import Module, * as moduleNamespace from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const require = Module.createRequire(import.meta.url);
const here = fileURLToPath(import.meta.url);

const nodeExports = [
    'Module',
    'SourceMap',
    '_cache',
    '_debug',
    '_extensions',
    '_findPath',
    '_initPaths',
    '_load',
    '_nodeModulePaths',
    '_pathCache',
    '_preloadModules',
    '_resolveFilename',
    '_resolveLookupPaths',
    'builtinModules',
    'constants',
    'createRequire',
    'enableCompileCache',
    'findPackageJSON',
    'findSourceMap',
    'flushCompileCache',
    'getCompileCacheDir',
    'getSourceMapsSupport',
    'globalPaths',
    'isBuiltin',
    'register',
    'registerHooks',
    'runMain',
    'setSourceMapsSupport',
    'stripTypeScriptTypes',
    'syncBuiltinESMExports',
];

test('node:module has every Node.js export', () => {
    for (const name of nodeExports) {
        assert(name in Module, `Module.${name}`);
        assert(name in moduleNamespace, `named export ${name}`);
    }

    for (const name of ['_readPackage', '_stat', 'wrap', 'wrapper']) {
        assert(name in Module, `Module.${name}`);
        assert(!(name in moduleNamespace), `no named export ${name}`);
    }

    equal(Module.wrap('x'), `${Module.wrapper[0]}x${Module.wrapper[1]}`);
    equal(Module.constants.compileCacheStatus.DISABLED, 3);
    assert(Array.isArray(Module.globalPaths));
});

test('replacing _resolveFilename and _load changes require', () => {
    const originalResolve = Module._resolveFilename;
    const originalLoad = Module._load;

    try {
        Module._resolveFilename = function (request, ...rest) {
            const aliased = request === 'tuki-test-alias' ? 'path' : request;

            return originalResolve.call(this, aliased, ...rest);
        };
        equal(require('tuki-test-alias'), require('node:path'));
    } finally {
        Module._resolveFilename = originalResolve;
    }

    try {
        Module._load = function (request, parent, isMain) {
            return request === 'tuki-test-virtual'
                ? 42
                : originalLoad.call(this, request, parent, isMain);
        };
        equal(require('tuki-test-virtual'), 42);
        equal(typeof require('node:fs').readFileSync, 'function');
    } finally {
        Module._load = originalLoad;
    }

    assertThrows(() => require('tuki-test-alias'), { code: 'MODULE_NOT_FOUND' });
});

test('path helpers match Node', () => {
    const root = path.parse(os.tmpdir()).root;
    const nested = path.join(root, 'a', 'b');

    equal(
        Module._nodeModulePaths(nested).join(','),
        [
            path.join(nested, 'node_modules'),
            path.join(root, 'a', 'node_modules'),
            path.join(root, 'node_modules'),
        ].join(','),
    );
    equal(Module._stat(here), 0);
    equal(Module._stat(path.dirname(here)), 1);
    // A libuv error code: UV_ENOENT is -4058 on Windows.
    equal(
        Module._stat(path.join(path.dirname(here), 'missing')),
        process.platform === 'win32' ? -4058 : -2,
    );
    equal(Module._findPath(path.basename(here), [path.dirname(here)]), here);
    equal(Module._findPath('missing', [path.dirname(here)]), false);
    equal(Module._resolveLookupPaths('node:fs'), null);

    const missing = Module._readPackage(path.join(path.dirname(here), 'missing'));
    equal(missing.exists, false);
    equal(missing.type, 'none');
});

test('findPackageJSON finds the owning package', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-find-package-'));

    try {
        fs.mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true });
        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"app","type":"module"}');
        fs.writeFileSync(path.join(root, 'node_modules', 'dep', 'package.json'), '{"name":"dep"}');

        const base = path.join(root, 'index.js');
        // Node on Windows can return the namespaced \\?\ form of the same path.
        const found = (specifier) =>
            Module.findPackageJSON(specifier, base)?.replace(/^\\\\\?\\/, '');

        equal(found('.'), path.join(root, 'package.json'));
        equal(found('dep/sub'), path.join(root, 'node_modules', 'dep', 'package.json'));
        assertThrows(() => Module.findPackageJSON('missing-dep', base), {
            code: 'ERR_MODULE_NOT_FOUND',
        });

        const info = Module._readPackage(root);
        equal(info.name, 'app');
        equal(info.type, 'module');
        equal(info.exists, true);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('SourceMap decodes mappings', () => {
    const map = new Module.SourceMap({
        version: 3,
        sources: ['a.ts'],
        names: ['foo'],
        mappings: 'AAAA,EAAEA;AACA',
    });

    const entry = map.findEntry(0, 2);
    equal(entry.originalSource, 'a.ts');
    equal(entry.originalColumn, 2);
    equal(entry.name, 'foo');
    // Node adds the generated line offset to the original line.
    equal(map.findOrigin(2, 1).lineNumber, 2);
    equal(map.payload.sources[0], 'a.ts');
    equal(Object.keys(map.findEntry(-1, 0)).length, 0);
});
