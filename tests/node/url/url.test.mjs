import url from 'node:url';
import bare from 'url';
import querystring from 'node:querystring';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
} from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

test('URL constructors share identities across globals, imports and require', () => {
    equal(url, bare);
    equal(require('url'), url);
    equal(require('node:url'), url);

    for (const name of ['URL', 'URLSearchParams', 'URLPattern']) {
        equal(url[name], globalThis[name]);
        equal(require('url')[name], globalThis[name]);
    }

    equal(require('querystring'), querystring);
    equal(Object.getOwnPropertyDescriptor(URLPattern, 'prototype').writable, true);
    equal(Object.getOwnPropertyDescriptor(URLPattern, 'arguments').value, null);
});

test('file URL buffer conversion preserves bytes and accepts platform overrides', () => {
    equal(
        url.fileURLToPathBuffer('file:///a%FF%2Fb', { windows: false }).toString('hex'),
        '2f61ff2f62',
    );
    equal(url.fileURLToPathBuffer('file:///C:/a%5Cb', { windows: true }).toString(), 'C:\\a\\b');
    equal(
        url.fileURLToPath('file://xn--9ca.test/share/a', { windows: true }),
        '\\\\é.test\\share\\a',
    );
    equal(url.fileURLToPath('file:///C:/a', { windows: false }), '/C:/a');
    equal(url.pathToFileURL('C:\\a b\\', { windows: true }).href, 'file:///C:/a%20b/');
    assertThrows(() => url.fileURLToPath('file:///a%FF'), URIError);
    assertThrows(() => url.fileURLToPath('file:///a%2Fb'), { code: 'ERR_INVALID_FILE_URL_PATH' });
});

test('filesystem URL validation shares node:url conversion and error context', () => {
    const fixture = new URL('./vendor/test-url-urltooptions.js', import.meta.url);
    const path = url.fileURLToPath(fixture);

    equal(readFileSync(fixture, 'utf8'), readFileSync(path, 'utf8'));

    for (const operation of [url.fileURLToPath, readFileSync]) {
        const value = new URL('file:///a%2Fb');
        let error;

        try {
            operation(value);
        } catch (caught) {
            error = caught;
        }

        equal(error.code, 'ERR_INVALID_FILE_URL_PATH');
        equal(error.input, value);
    }
});

test('legacy parsing stays separate from modern host parsing', () => {
    equal(url.parse('http://09/').hostname, '09');
    equal(URL.canParse('http://09/'), false);
    equal(url.parse('http://a:bad/').pathname, '/:bad/');
    assertEquals({ ...url.parse('/?x=1&x=2', true).query }, { x: ['1', '2'] });
    equal(Object.getPrototypeOf(querystring.parse('__proto__=value')), null);
});

test('private URL modules cannot be loaded through cached CommonJS or aliases', async () => {
    new URL('https://example.test/').searchParams.sort();
    new URLPattern({ pathname: '/:id' }).test('https://example.test/value');

    for (const name of [
        'tuki:url/ops',
        'tuki:url/private',
        'tuki:url/config',
        'tuki:node-url/helpers',
    ]) {
        assertThrows(() => require(name));
        let denied = false;

        try {
            await import(name);
        } catch {
            denied = true;
        }

        assert(denied, name);
    }
});

test('Node URL validation preserves missing-argument and tuple codes', () => {
    const params = new URLSearchParams();

    for (const operation of [() => new URL(), () => URL.parse(), () => URL.canParse()]) {
        assertThrows(operation, {
            code: 'ERR_MISSING_ARGS',
            message: 'The "url" argument must be specified',
        });
    }

    assertThrows(() => params.append('a'), {
        code: 'ERR_MISSING_ARGS',
        message: 'The "name" and "value" arguments must be specified',
    });
    assertThrows(() => params.forEach(), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => new URLSearchParams([['a']]), { code: 'ERR_INVALID_TUPLE' });
    assertThrows(() => new URLSearchParams({ [Symbol.iterator]: 1 }), {
        code: 'ERR_ARG_NOT_ITERABLE',
    });
    equal(url.pathToFileURL.length, 2);

    const iterator = params.entries();
    const prototype = Object.getPrototypeOf(iterator);

    equal(Object.hasOwn(prototype, 'constructor'), false);
    equal(Object.getOwnPropertyDescriptor(prototype, 'next').enumerable, true);
    assertThrows(() => iterator.next.call({}), { code: 'ERR_INVALID_THIS' });
});
