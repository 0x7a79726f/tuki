import url from 'node:url';
import querystring from 'node:querystring';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const report = (name, operation) => {
    try {
        const value = operation();
        console.log(JSON.stringify([name, value === undefined ? { undefined: true } : value]));
    } catch (error) {
        console.log(
            JSON.stringify([
                name,
                {
                    name: error.name,
                    code: error.code,
                    input: error.input instanceof URL ? error.input.href : error.input,
                    base: error.base,
                },
            ]),
        );
    }
};
const components = (value) =>
    Object.fromEntries(
        [
            'href',
            'origin',
            'protocol',
            'username',
            'password',
            'host',
            'hostname',
            'port',
            'pathname',
            'search',
            'hash',
        ].map((name) => [name, value[name]]),
    );

report('identities', () => [
    url.URL === URL,
    url.URLSearchParams === URLSearchParams,
    url.URLPattern === URLPattern,
    require('url') === url,
    require('url').URL === URL,
    require('querystring') === querystring,
]);

for (const input of [
    'https://a:b@名.test:443/a/../b?q=💩#fragment',
    'http://0x7f.1/',
    'http://[::1]:8080/',
    'file:///C:/a%20b',
    'file://localhost/a',
    'blob:https://example.test/uuid',
    'mailto:a@b.test',
    'data:text/plain,a b',
    'custom://host/a?x=1',
    'custom:opaque path ',
    '\ud800',
    'https://\ud800.test',
    'https://example.test/\ud800?\udfff=💩',
    'https://a:65536',
    'http://a%2Fb',
]) {
    report(['url', input], () => components(new URL(input)));
    report(['canParse', input], () => URL.canParse(input));
    report(['parse', input], () => URL.parse(input)?.href ?? null);
}

for (const base of [undefined, null, 'https://base.test/a/b?c#d', 'custom:opaque', 'invalid']) {
    for (const input of [
        '../relative',
        '',
        '//other.test/x',
        'https://absolute.test',
        '?a=2',
        '#hash',
    ]) {
        report(['base', input, base], () => components(new URL(input, base)));
    }
}

for (const component of [
    'href',
    'protocol',
    'username',
    'password',
    'host',
    'hostname',
    'port',
    'pathname',
    'search',
    'hash',
]) {
    for (const value of [
        '',
        'https://new.test/a?x#f',
        'a b',
        '\ud800',
        '65536',
        'http:',
        null,
        undefined,
    ]) {
        report(['setter', component, value], () => {
            const target = new URL('https://user:pass@example.test:8080/a?x=1#h');
            const params = target.searchParams;

            target[component] = value;

            return [components(target), String(params), target.searchParams === params];
        });
    }
}

for (const input of ['', '?a=1+a&a=2&empty&=v', 'x=%FF&x=%EF%BF%BD', '\ud800=💩', '&&a&&b==c']) {
    for (const value of [undefined, '', '1 a', null, '\ud800']) {
        report(['params', input, value], () => {
            const params = new URLSearchParams(input);
            const before = [
                params.size,
                params.get('a'),
                params.getAll('a'),
                params.has('a', value),
            ];

            params.delete('a', value);
            params.append('💩', 'x y');
            params.set('empty', value);
            params.sort();

            return [before, params.size, [...params], String(params)];
        });
    }
}

for (const domain of [
    '',
    'é.test',
    'xn--9ca.test',
    '0x7f.1',
    '127.1',
    '09',
    '[::1]',
    'a/b',
    'a:80',
    'a#b',
    'a?b',
    '\ud800',
    'a\u200db',
    'a\u00adb',
    'a%2eb',
]) {
    report(['idna', domain], () => [url.domainToASCII(domain), url.domainToUnicode(domain)]);
}

for (const windows of [false, true]) {
    for (const input of [
        'file:///C:/a%20b',
        'file:///a%FF%2Fb',
        'file:///a%ZZ',
        'file:///a%00b',
        'file://xn--9ca.test/share/a',
        'file:///C:/a%5Cb',
        'file:///a%2fb',
        'https://a.test/',
        null,
        {},
        1,
    ]) {
        report(['fileURLToPath', windows, input], () => url.fileURLToPath(input, { windows }));
        report(['fileURLToPathBuffer', windows, input], () =>
            url.fileURLToPathBuffer(input, { windows }).toString('hex'),
        );
    }

    for (const input of [
        '/a b/#?%~[]^|',
        'C:\\a b\\',
        '\\\\名.test\\share\\a',
        '/a\n\ud800',
        null,
        {},
    ]) {
        report(['pathToFileURL', windows, input], () => url.pathToFileURL(input, { windows }).href);
    }
}

for (const input of [
    'http://a:09/a?b#c',
    'http://09',
    'mailto:a@b',
    '//a/b',
    '/a b?x=1&x=2',
    'http://a\\b',
    'http://a:bad',
    'http://fail℀fail.test',
    null,
    1,
    {},
]) {
    report(['legacy', input], () => {
        const parsed = url.parse(input, true, true);

        return [
            { ...parsed },
            url.format(parsed),
            url.resolve(input, '../other'),
            { ...url.resolveObject(parsed, '?z=2') },
        ];
    });
}

for (const input of ['', 'a=1&a=2', 'a=%FF&b=%ZZ', 'a+b=c+d', '__proto__=x&constructor=y']) {
    for (const maxKeys of [0, 1, Infinity, NaN]) {
        report(['querystring', input, maxKeys], () => {
            const parsed = querystring.parse(input, '&', '=', { maxKeys });

            return [Object.getPrototypeOf(parsed), parsed, querystring.stringify(parsed)];
        });
    }
}

for (const input of [
    { pathname: '/:name' },
    { pathname: '/:id((?=a)a|b)/:optional?' },
    { pathname: '/([[a-z]--a])' },
    'https://:sub.example.test/:path*',
    undefined,
    null,
]) {
    report(['pattern', input], () => {
        const pattern = new URLPattern(input, { ignoreCase: true });

        return [
            'https://example.test/A',
            'https://sub.example.test/a/b',
            { pathname: '/z' },
            null,
        ].map((value) => {
            const result = pattern.exec(value);

            if (result !== null) {
                // Node emits groups from C++ unordered_map iteration, which varies
                // with the standard library. Compare every name and value in a
                // stable order, including unmatched groups. WPT checks the records.
                for (const name of [
                    'protocol',
                    'username',
                    'password',
                    'hostname',
                    'port',
                    'pathname',
                    'search',
                    'hash',
                ]) {
                    result[name].groups = Object.entries(result[name].groups).sort(
                        ([first], [second]) => (first < second ? -1 : first > second ? 1 : 0),
                    );
                }
            }

            return [pattern.test(value), result];
        });
    });
}

report('coercion order', () => {
    const effects = [];
    const value = (name, text) => ({
        toString() {
            effects.push(name);
            return text;
        },
    });
    const target = new URL(value('url', './a'), value('base', 'https://example.test/'));

    target.searchParams.set(value('name', 'x'), value('value', '\ud800'));

    return [effects, target.href];
});

for (const [name, operation] of [
    ['URL missing', () => new URL()],
    ['parse missing', () => URL.parse()],
    ['canParse missing', () => URL.canParse()],
    ['append missing', () => new URLSearchParams().append('a')],
    ['set missing', () => new URLSearchParams().set()],
    ['callback missing', () => new URLSearchParams().forEach()],
    ['tuple invalid', () => new URLSearchParams([['a']])],
    ['iterator invalid', () => new URLSearchParams({ [Symbol.iterator]: 1 })],
]) {
    report(name, operation);
}
