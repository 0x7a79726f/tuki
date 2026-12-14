import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function serializesTo(url, expected) {
    equal(url.href, expected);
    equal(url.toString(), expected);
    equal(url.toJSON(), expected);
    equal(JSON.stringify(url), JSON.stringify(expected));
}

test('URL serialization and component reads remain consistent after mutations', () => {
    const url = new URL('https://user:pass@example.test:8443/first?x=1#old');

    serializesTo(url, 'https://user:pass@example.test:8443/first?x=1#old');
    equal(url.pathname, '/first');
    serializesTo(url, 'https://user:pass@example.test:8443/first?x=1#old');

    for (const [property, value, expected] of [
        ['pathname', '/second', 'https://user:pass@example.test:8443/second?x=1#old'],
        ['hash', '#new', 'https://user:pass@example.test:8443/second?x=1#new'],
        ['username', 'name', 'https://name:pass@example.test:8443/second?x=1#new'],
        ['password', '', 'https://name@example.test:8443/second?x=1#new'],
        ['hostname', 'other.test', 'https://name@other.test:8443/second?x=1#new'],
        ['port', '', 'https://name@other.test/second?x=1#new'],
        ['protocol', 'http:', 'http://name@other.test/second?x=1#new'],
        ['search', '?q=a%20b', 'http://name@other.test/second?q=a%20b#new'],
        ['href', 'https://final.test/end', 'https://final.test/end'],
    ]) {
        url[property] = value;
        serializesTo(url, expected);
        equal(url[property], value);
        serializesTo(url, expected);
    }
});

test('search parameter mutations invalidate serialization and component views', () => {
    const url = new URL('https://example.test/path?b=2&a=1');
    const params = url.searchParams;

    serializesTo(url, 'https://example.test/path?b=2&a=1');
    params.append('space', 'a b');
    serializesTo(url, 'https://example.test/path?b=2&a=1&space=a+b');
    equal(url.pathname, '/path');
    params.sort();
    serializesTo(url, 'https://example.test/path?a=1&b=2&space=a+b');
    equal(url.search, '?a=1&b=2&space=a+b');
    params.set('a', '3');
    serializesTo(url, 'https://example.test/path?a=3&b=2&space=a+b');
    params.delete('space');
    serializesTo(url, 'https://example.test/path?a=3&b=2');
    url.href = 'https://other.test/?next=4';
    equal(params.get('next'), '4');
    params.append('final', '5');
    serializesTo(url, 'https://other.test/?next=4&final=5');
});

test('URL parsing handles ASCII, Latin-1, astral characters and lone surrogates', () => {
    for (const [source, expected] of [
        ['https://example.test/ascii', 'https://example.test/ascii'],
        ['https://example.test/\u00ff', 'https://example.test/%C3%BF'],
        ['https://example.test/💩', 'https://example.test/%F0%9F%92%A9'],
        ['https://example.test/\ud800', 'https://example.test/%EF%BF%BD'],
    ]) {
        equal(URL.canParse(source), true);
        serializesTo(new URL(source), expected);
        serializesTo(URL.parse(source), expected);
    }

    serializesTo(
        new URL('../\u00ff', 'https://example.test/base/💩/'),
        'https://example.test/base/%C3%BF',
    );
    const parsed = URL.parse('https://example.test/');

    Object.setPrototypeOf(parsed, null);
    assertThrows(() => structuredClone(parsed), { name: 'DataCloneError' });
});
