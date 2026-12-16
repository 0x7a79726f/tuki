import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire, registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { test } from '../../harness/mod.mjs';

const isTuki = typeof process.versions.tuki === 'string';
const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-hooks-')));
const require = createRequire(path.join(directory, 'index.cjs'));
let fileCount = 0;

// Every test uses new files, because the module caches outlive deregistered hooks.
function writeFile(extension, source) {
    const file = path.join(directory, `file-${fileCount++}${extension}`);

    fs.writeFileSync(file, source);

    return file;
}

function withHooks(hooks, callback) {
    const registered = registerHooks(hooks);
    let result;

    try {
        result = callback();
    } catch (error) {
        registered.deregister();
        throw error;
    }

    if (result instanceof Promise) {
        return result.finally(() => registered.deregister());
    }

    registered.deregister();

    return result;
}

process.on('exit', () => {
    fs.rmSync(directory, { recursive: true, force: true });
});

test('registerHooks validates its hooks', () => {
    assert.equal(Module.registerHooks, registerHooks);
    assert.throws(() => registerHooks({ resolve: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
    assert.throws(() => registerHooks({ load: 'load' }), { code: 'ERR_INVALID_ARG_TYPE' });

    const registered = registerHooks({});

    assert.equal(typeof registered.deregister, 'function');
    registered.deregister();
});

test('hooks can provide a virtual ES module', async () => {
    const namespace = await withHooks(
        {
            resolve(specifier, context, nextResolve) {
                if (specifier === 'virtual:answer') {
                    return { url: 'virtual:answer', format: 'module', shortCircuit: true };
                }

                return nextResolve(specifier, context);
            },
            load(url, context, nextLoad) {
                if (url === 'virtual:answer') {
                    assert.equal(context.format, 'module');

                    return { format: 'module', source: 'export default 42;', shortCircuit: true };
                }

                return nextLoad(url, context);
            },
        },
        () => import('virtual:answer'),
    );

    assert.equal(namespace.default, 42);
});

test('the last registered hook runs first', async () => {
    const file = writeFile('.mjs', 'export const value = "file";');
    const calls = [];
    const first = registerHooks({
        resolve(specifier, context, nextResolve) {
            calls.push(`first ${specifier}`);

            return nextResolve(specifier, context);
        },
    });
    const second = registerHooks({
        resolve(specifier, context, nextResolve) {
            calls.push(`second ${specifier}`);

            return nextResolve(
                specifier === 'alias:file' ? pathToFileURL(file).href : specifier,
                context,
            );
        },
    });

    try {
        const namespace = await import('alias:file');

        assert.equal(namespace.value, 'file');
        assert.deepEqual(calls, ['second alias:file', `first ${pathToFileURL(file).href}`]);
    } finally {
        first.deregister();
        second.deregister();
    }
});

test('a hook that skips next must short-circuit', async () => {
    const file = writeFile('.mjs', 'export {};');

    await withHooks(
        {
            resolve(specifier, context, nextResolve) {
                if (specifier.endsWith(path.basename(file))) {
                    return { url: pathToFileURL(file).href };
                }

                return nextResolve(specifier, context);
            },
        },
        () =>
            assert.rejects(import(pathToFileURL(file).href), {
                code: 'ERR_INVALID_RETURN_PROPERTY_VALUE',
            }),
    );
});

test('deregistered hooks no longer run', async () => {
    const file = writeFile('.mjs', 'export const value = 1;');
    let calls = 0;
    const registered = registerHooks({
        load(url, context, nextLoad) {
            calls++;

            return nextLoad(url, context);
        },
    });

    registered.deregister();
    await import(pathToFileURL(file).href);

    assert.equal(calls, 0);
});

test('the default ES module load returns the file as bytes', async () => {
    const file = writeFile('.mjs', 'export const value = "original";');
    const url = pathToFileURL(file).href;
    let loaded;

    const namespace = await withHooks(
        {
            load(hookUrl, context, nextLoad) {
                const result = nextLoad(hookUrl, context);

                if (hookUrl !== url) {
                    return result;
                }

                loaded = result;

                const source = new TextDecoder().decode(result.source);

                return {
                    ...result,
                    source: new TextEncoder().encode(source.replace('original', 'changed')),
                };
            },
        },
        () => import(url),
    );

    assert.equal(namespace.value, 'changed');
    assert.equal(loaded.format, 'module');
    assert(loaded.source instanceof Uint8Array);
});

test('require() runs resolve and load hooks', () => {
    const file = writeFile('.cjs', 'module.exports = "original";');
    const contexts = [];

    const value = withHooks(
        {
            resolve(specifier, context, nextResolve) {
                if (specifier === 'alias:cjs') {
                    contexts.push(context);

                    return nextResolve(file, context);
                }

                return nextResolve(specifier, context);
            },
            load(url, context, nextLoad) {
                const result = nextLoad(url, context);

                if (url !== pathToFileURL(file).href) {
                    return result;
                }

                assert.equal(result.format, 'commonjs');
                assert.equal(typeof result.source, 'string');

                return { ...result, source: result.source.replace('original', 'changed') };
            },
        },
        () => require('alias:cjs'),
    );

    assert.equal(value, 'changed');
    assert(contexts[0].conditions.includes('require'));
    assert.equal(contexts[0].parentURL, pathToFileURL(path.join(directory, 'index.cjs')).href);
});

test('require.resolve() runs resolve hooks', () => {
    const file = writeFile('.cjs', 'module.exports = 1;');

    const resolved = withHooks(
        {
            resolve(specifier, context, nextResolve) {
                return nextResolve(specifier === 'alias:resolve' ? file : specifier, context);
            },
        },
        () => require.resolve('alias:resolve'),
    );

    assert.equal(resolved, file);
});

test('load hooks also run for built-in modules', () => {
    const urls = [];

    const os = withHooks(
        {
            load(url, context, nextLoad) {
                urls.push(url);

                return nextLoad(url, context);
            },
        },
        () => require('node:os'),
    );

    assert.equal(typeof os.platform, 'function');
    assert.deepEqual(urls, ['node:os']);
});

test(
    'hooks cannot reach private modules',
    async () => {
        await withHooks(
            {
                resolve(specifier, context, nextResolve) {
                    if (specifier === 'private:ops') {
                        return { url: 'tuki:core/ops', shortCircuit: true };
                    }

                    return nextResolve(specifier, context);
                },
            },
            () => assert.rejects(import('private:ops'), { code: 'ERR_ACCESS_DENIED' }),
        );
    },
    { skip: isTuki ? undefined : 'Tuki private modules' },
);
