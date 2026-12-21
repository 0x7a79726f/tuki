import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module, {
    createRequire,
    findSourceMap,
    getSourceMapsSupport,
    setSourceMapsSupport,
} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { test } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);
const fixtures = fileURLToPath(new URL('./fixtures/source-maps/', import.meta.url));
const inlineFile = path.join(fixtures, 'inline.cjs');
const externalFile = path.join(fixtures, 'external.mjs');

// Node leaves source maps off by default. Tuki applies external maps by default.
const enabledByDefault = typeof process.versions.tuki === 'string';

function printSupport(args, source = 'console.log(JSON.stringify(m.getSourceMapsSupport()))') {
    const result = spawnSync(
        process.execPath,
        [...args, '-e', `const m = require('node:module');\n${source}`],
        { encoding: 'utf8' },
    );

    assert.equal(result.stderr, '');
    assert.equal(result.status, 0);

    return JSON.parse(result.stdout);
}

function withSupport(enabled, options, callback) {
    const previous = getSourceMapsSupport();

    setSourceMapsSupport(enabled, options);

    try {
        return callback();
    } finally {
        setSourceMapsSupport(previous.enabled, previous);
    }
}

function stackOf(callback) {
    try {
        callback();
    } catch (error) {
        return error.stack;
    }

    assert.fail('expected the callback to throw');
}

test('getSourceMapsSupport reports the default support', () => {
    const support = getSourceMapsSupport();

    assert.equal(Object.getPrototypeOf(support), null);
    assert.deepEqual(
        { ...support },
        { enabled: enabledByDefault, nodeModules: false, generatedCode: false },
    );
    assert(Object.isFrozen(support));
    assert.equal(getSourceMapsSupport(), support);
    assert.equal(Module.getSourceMapsSupport, getSourceMapsSupport);
    assert.equal(Module.setSourceMapsSupport, setSourceMapsSupport);
    assert.equal(Module.findSourceMap, findSourceMap);
    assert.equal(findSourceMap.length, 1);
});

test('setSourceMapsSupport validates its arguments', () => {
    assert.throws(() => setSourceMapsSupport('yes'), { code: 'ERR_INVALID_ARG_TYPE' });
    assert.throws(() => setSourceMapsSupport(true, null), { code: 'ERR_INVALID_ARG_TYPE' });
    assert.throws(() => setSourceMapsSupport(true, { nodeModules: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    assert.throws(() => setSourceMapsSupport(true, { generatedCode: 'no' }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('setSourceMapsSupport replaces the reported support', () => {
    const before = getSourceMapsSupport();

    withSupport(true, { nodeModules: true }, () => {
        const support = getSourceMapsSupport();

        assert.notEqual(support, before);
        assert.deepEqual(
            { ...support },
            { enabled: true, nodeModules: true, generatedCode: false },
        );
    });

    assert.deepEqual({ ...getSourceMapsSupport() }, { ...before });
});

test('process.sourceMapsEnabled is a read-only accessor', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'sourceMapsEnabled');

    assert.equal(typeof descriptor.get, 'function');
    assert.equal(descriptor.set, undefined);
    assert.equal(descriptor.enumerable, true);
    assert.equal(descriptor.configurable, true);
    assert.equal(process.sourceMapsEnabled, enabledByDefault);
});

test('process.setSourceMapsEnabled sets every support flag', () => {
    const previous = getSourceMapsSupport();

    assert.throws(() => process.setSourceMapsEnabled(1), { code: 'ERR_INVALID_ARG_TYPE' });

    try {
        process.setSourceMapsEnabled(true);
        assert.equal(process.sourceMapsEnabled, true);
        assert.deepEqual(
            { ...getSourceMapsSupport() },
            { enabled: true, nodeModules: true, generatedCode: true },
        );

        process.setSourceMapsEnabled(false);
        assert.equal(process.sourceMapsEnabled, false);
        assert.deepEqual(
            { ...getSourceMapsSupport() },
            { enabled: false, nodeModules: false, generatedCode: false },
        );
    } finally {
        setSourceMapsSupport(previous.enabled, previous);
    }
});

test('findSourceMap ignores values that cannot name a module', () => {
    assert.equal(findSourceMap(1), undefined);
    assert.equal(findSourceMap('node:fs'), undefined);
    assert.equal(findSourceMap(fileURLToPath(import.meta.url)), undefined);
});

test('an inline source map applies to stacks and findSourceMap', () => {
    const { stack, map } = withSupport(true, {}, () => {
        const inline = require(inlineFile);

        return { stack: stackOf(() => inline.fail()), map: findSourceMap(inlineFile) };
    });

    assert.match(stack, /inline-original\.ts:6:5/);
    assert(map instanceof Module.SourceMap);
    assert.equal(findSourceMap(pathToFileURL(inlineFile).href), map);
    assert.deepEqual(map.payload.sources, [
        pathToFileURL(path.join(fixtures, 'inline-original.ts')).href,
    ]);
    assert.deepEqual(map.lineLengths, [13, 32, 28, 2, 170, 0]);
    assert.deepEqual(map.findEntry(2, 2), {
        generatedLine: 2,
        generatedColumn: 2,
        originalSource: map.payload.sources[0],
        originalLine: 5,
        originalColumn: 4,
        name: undefined,
    });
});

test('an external source map resolves its URL and sourceRoot', async () => {
    const previous = getSourceMapsSupport();
    let stack;
    let map;

    setSourceMapsSupport(true);

    try {
        const external = await import(pathToFileURL(externalFile).href);

        stack = stackOf(() => external.fail());
        map = findSourceMap(externalFile);
    } finally {
        setSourceMapsSupport(previous.enabled, previous);
    }

    const original = pathToFileURL(path.join(fixtures, 'src/external.ts')).href;

    // Node prints a file path, which uses backslashes on Windows.
    assert.match(stack, /src[\\/]external\.ts:9:7/);
    assert.equal(map.payload.sourceRoot, '');
    assert.deepEqual(map.payload.sources, [original]);
    assert.deepEqual(map.payload.sourcesContent, ['// original\n']);
    assert.equal(map.findEntry(1, 2).originalLine, 8);
    assert.equal(map.findEntry(1, 2).originalColumn, 6);
});

test('maps under node_modules apply only when nodeModules is set', () => {
    // require() reports real paths, and the temporary directory may be behind a symlink.
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-source-maps-')));
    const source = fs.readFileSync(inlineFile, 'utf8');

    try {
        for (const name of ['skipped', 'mapped']) {
            const file = path.join(directory, 'node_modules', name, 'index.cjs');

            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, source);
        }

        const skipped = path.join(directory, 'node_modules/skipped/index.cjs');
        const mapped = path.join(directory, 'node_modules/mapped/index.cjs');

        withSupport(true, {}, () => require(skipped));
        withSupport(true, { nodeModules: true }, () => {
            require(mapped);

            assert(findSourceMap(mapped) instanceof Module.SourceMap);
            assert.equal(findSourceMap(skipped), undefined);
            assert.match(
                stackOf(() => require(mapped).fail()),
                /inline-original\.ts:6:5/,
            );
            assert.doesNotMatch(
                stackOf(() => require(skipped).fail()),
                /inline-original\.ts/,
            );
        });

        // findSourceMap skips node_modules while nodeModules is unset.
        assert.equal(findSourceMap(mapped), undefined);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('--enable-source-maps enables every support flag', () => {
    assert.deepEqual(printSupport(['--enable-source-maps']), {
        enabled: true,
        nodeModules: true,
        generatedCode: true,
    });
});

test('--no-enable-source-maps disables source maps', () => {
    assert.deepEqual(printSupport(['--no-enable-source-maps']), {
        enabled: false,
        nodeModules: false,
        generatedCode: false,
    });
});

test('workers inherit source map flags through execArgv', () => {
    const source = `
        const { Worker } = require('node:worker_threads');
        const worker = new Worker(
            "const { parentPort } = process.getBuiltinModule('node:worker_threads');" +
                "parentPort.postMessage(process.getBuiltinModule('node:module').getSourceMapsSupport())",
            { eval: true },
        );
        worker.once('message', (support) => console.log(JSON.stringify(support)));
    `;

    assert.deepEqual(printSupport(['--enable-source-maps'], source), {
        enabled: true,
        nodeModules: true,
        generatedCode: true,
    });
});
