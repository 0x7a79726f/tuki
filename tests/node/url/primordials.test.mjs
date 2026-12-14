// META: {"runtimes":["tuki"]}
import { createRequire } from 'node:module';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

test('first Node URL and querystring use ignores changed intrinsics and Buffer methods', () => {
    const NativeBuffer = Buffer;
    const from = NativeBuffer.from;
    const concat = NativeBuffer.concat;
    const slice = NativeBuffer.prototype.slice;
    const NativeBoolean = Boolean;
    const iterator = Array.prototype[Symbol.iterator];
    const bad = () => {
        throw new Error('Mutated intrinsic was called');
    };
    let path;
    let legacy;
    let query;
    let buffer;

    try {
        globalThis.Boolean = bad;
        NativeBuffer.from = bad;
        NativeBuffer.concat = bad;
        NativeBuffer.prototype.slice = bad;
        Array.prototype[Symbol.iterator] = bad;

        const url = require('node:url');
        const qs = require('node:querystring');

        path = url.pathToFileURL('/a b', { windows: false }).href;
        legacy = url.parse('https://example.test/a?x=1', true).query.x;
        query = qs.stringify(qs.parse('x=%FF&name=a+b'));
        buffer = url.fileURLToPathBuffer('file:///C:/a%FF', { windows: true });
    } finally {
        globalThis.Boolean = NativeBoolean;
        NativeBuffer.from = from;
        NativeBuffer.concat = concat;
        NativeBuffer.prototype.slice = slice;
        Array.prototype[Symbol.iterator] = iterator;
    }

    equal(path, 'file:///a%20b');
    equal(legacy, '1');
    equal(query, 'x=%EF%BF%BD&name=a%20b');
    equal(buffer.toString('hex'), '433a5c61ff');
});
