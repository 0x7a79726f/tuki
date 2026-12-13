import {
    test,
    assert,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
} from '../../harness/mod.mjs';

test('URL coercion can reenter and mutate the same live parameter list', () => {
    const url = new URL('https://example.test/?old=1');
    const params = url.searchParams;
    const key = {
        toString() {
            url.href = 'https://other.test/?base=2';
            return 'new';
        },
    };
    const value = {
        toString() {
            params.append('nested', '3');
            return '\ud800';
        },
    };

    params.set(key, value);

    equal(url.searchParams, params);
    equal(url.href, 'https://other.test/?base=2&nested=3&new=%EF%BF%BD');
    assertEquals(
        [...params],
        [
            ['base', '2'],
            ['nested', '3'],
            ['new', '\ufffd'],
        ],
    );
});

test('iterators and callbacks observe URL setters and parameter mutation', () => {
    const url = new URL('https://example.test/?a=1&b=2');
    const iterator = url.searchParams.entries();

    assertEquals(iterator.next(), { value: ['a', '1'], done: false });
    url.search = '?x=3&y=4&z=5';
    assertEquals(iterator.next(), { value: ['y', '4'], done: false });
    url.searchParams.delete('x');
    equal(iterator.next().done, true);
    url.searchParams.append('last', '6');
    equal(iterator.next().done, true);

    const visited = [];

    url.searchParams.forEach((value, key, owner) => {
        visited.push([key, value]);
        equal(owner, url.searchParams);

        if (key === 'y') {
            url.search = '?first=0&second=1';
        }
    });

    assertEquals(visited, [
        ['y', '4'],
        ['second', '1'],
    ]);
});

test('URL interfaces have Web IDL descriptors, brands and shared iterator methods', () => {
    for (const Constructor of [URL, URLSearchParams, URLPattern]) {
        equal(Object.getOwnPropertyDescriptor(globalThis, Constructor.name).enumerable, false);
        if (Constructor !== URLPattern) {
            equal(Object.getOwnPropertyDescriptor(Constructor, 'prototype').writable, false);
        }
        equal(
            Object.getOwnPropertyDescriptor(Constructor.prototype, Symbol.toStringTag).writable,
            false,
        );
        equal(
            new Constructor(...(Constructor === URL ? ['about:blank'] : [])).constructor,
            Constructor,
        );
    }

    equal(Object.getOwnPropertyDescriptor(URL, 'parse').enumerable, true);
    equal(Object.getOwnPropertyDescriptor(URL, 'canParse').enumerable, true);
    equal(URL.length, 1);
    equal(URLSearchParams.length, 0);
    equal(URLPattern.length, 0);
    equal(URLSearchParams.prototype[Symbol.iterator], URLSearchParams.prototype.entries);
    equal(Object.getOwnPropertyDescriptor(URL.prototype, 'href').enumerable, true);
    equal(Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'append').enumerable, true);
    assertThrows(() => URL.prototype.toString.call({}), TypeError);
    assertThrows(() => URLSearchParams.prototype.get.call({}, 'a'), TypeError);
    assertThrows(() => URLPattern.prototype.test.call({}, 'https://example.test'), TypeError);
});

test('URLPattern returns ordered dictionaries and ECMAScript captures', () => {
    const pattern = new URLPattern({ pathname: '/:id((?=a)a|b)/:optional?' }, { ignoreCase: true });
    const result = pattern.exec('https://example.test/A');

    equal(pattern.hasRegExpGroups, true);
    equal(result.pathname.groups.id, 'A');
    equal(result.pathname.groups.optional, undefined);
    assertEquals(Object.keys(result), [
        'hash',
        'hostname',
        'inputs',
        'password',
        'pathname',
        'port',
        'protocol',
        'search',
        'username',
    ]);
    assertEquals(Object.keys(result.pathname), ['groups', 'input']);
    assertEquals(result.inputs, ['https://example.test/A']);
    equal(new URLPattern({ pathname: '/([[a-z]--a])' }).test({ pathname: '/z' }), true);
    equal(new URLPattern({ pathname: '/([[a-z]--a])' }).test({ pathname: '/a' }), false);
    equal(
        new URLPattern({ pathname: '/:id' }).exec('https://example.test/\ud800').pathname.groups.id,
        '%EF%BF%BD',
    );
});

test('URL objects remain uncloneable when their visible prototypes change', () => {
    for (const value of [new URL('about:blank'), new URLSearchParams(), new URLPattern()]) {
        Object.setPrototypeOf(value, null);
        Object.defineProperty(value, Symbol.toStringTag, { value: 'Object' });
        assertThrows(() => structuredClone({ nested: value }), { name: 'DataCloneError' });
    }
});

test('URL private modules remain inaccessible through import and require', async () => {
    for (const name of [
        'tuki:url/ops',
        'tuki:url/private',
        'tuki:url/config',
        'tuki:url/interfaces',
    ]) {
        let denied = false;

        try {
            await import(name);
        } catch {
            denied = true;
        }

        assert(denied, name);
    }
});

test('malformed UTF-8 is replaced before parameter lookup, sorting and serialization', () => {
    const params = new URLSearchParams('x=%FF&x=%EF%BF%BD&%FF=v&multi=%E2%28%A1');

    equal(params.has('x', '\ufffd'), true);
    assertEquals(params.getAll('x'), ['\ufffd', '\ufffd']);
    equal(params.get('\ufffd'), 'v');
    equal(params.get('multi'), '\ufffd(\ufffd');
    params.sort();
    equal(String(params), 'multi=%EF%BF%BD%28%EF%BF%BD&x=%EF%BF%BD&x=%EF%BF%BD&%EF%BF%BD=v');
    params.delete('x', '\ufffd');
    equal(params.has('x'), false);

    const url = new URL('https://example.test/?x=%FF');

    url.searchParams.append('next', 'value');
    equal(url.search, '?x=%EF%BF%BD&next=value');
});
