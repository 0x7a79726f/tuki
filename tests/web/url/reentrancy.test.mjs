// META: {"runtimes":["tuki"]}
// Node 24 reads the parameter list before converting arguments and iterates a stale copy.
import { test, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';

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
