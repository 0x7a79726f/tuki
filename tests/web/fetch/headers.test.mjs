import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function entries(headers) {
    return [...headers];
}

describe('Headers construction', () => {
    test('converts a record in property order and sorts iteration', () => {
        const headers = new Headers({ 'X-B': '2', 'Content-Type': 'text/plain', 'x-a': '1' });

        assertEquals(entries(headers), [
            ['content-type', 'text/plain'],
            ['x-a', '1'],
            ['x-b', '2'],
        ]);
    });

    test('converts sequences and combines repeated names', () => {
        const headers = new Headers([
            ['Accept', 'a'],
            ['accept', 'b'],
            ['Set-Cookie', 'one=1'],
            ['set-cookie', 'two=2'],
        ]);

        equal(headers.get('ACCEPT'), 'a, b');
        assertEquals(headers.getSetCookie(), ['one=1', 'two=2']);
        assertEquals(entries(headers), [
            ['accept', 'a, b'],
            ['set-cookie', 'one=1'],
            ['set-cookie', 'two=2'],
        ]);
    });

    test('rejects sequence pairs that do not have two items', () => {
        assertThrows(() => new Headers([['a']]), TypeError);
        assertThrows(() => new Headers([['a', 'b', 'c']]), TypeError);
    });

    test('rejects enumerable symbol record keys', () => {
        const withSymbol = { visible: 'yes', [Symbol('name')]: 'value' };

        assertThrows(() => new Headers(withSymbol), TypeError);
    });

    test('reads each record key descriptor before its value', () => {
        const log = [];
        const target = { a: '1', b: '2' };
        const proxy = new Proxy(target, {
            ownKeys(object) {
                log.push('ownKeys');
                return Reflect.ownKeys(object);
            },
            getOwnPropertyDescriptor(object, key) {
                log.push('descriptor ' + key);
                return Reflect.getOwnPropertyDescriptor(object, key);
            },
            get(object, key, receiver) {
                if (typeof key === 'string') {
                    log.push('get ' + key);
                }
                return Reflect.get(object, key, receiver);
            },
        });

        new Headers(proxy);
        assertEquals(log, ['ownKeys', 'descriptor a', 'get a', 'descriptor b', 'get b']);
    });

    test('converts names and values with ToString', () => {
        const headers = new Headers([[{ toString: () => 'X-Number' }, 42]]);

        equal(headers.get('x-number'), '42');
    });
});

describe('Headers validation', () => {
    test('rejects names that are not tokens', () => {
        for (const name of ['', 'a b', 'a:b', 'a\tb', 'é', '(', 'a"']) {
            assertThrows(() => new Headers([[name, 'value']]), TypeError, name);
        }
    });

    test('accepts every token character in names', () => {
        const name = "!#$%&'*+-.^_`|~09AZaz";
        const headers = new Headers([[name, 'value']]);

        equal(headers.get(name), 'value');
    });

    test('rejects names and values outside ByteString', () => {
        assertThrows(() => new Headers([['Ā', 'value']]), TypeError);
        assertThrows(() => new Headers([['name', 'Ā']]), TypeError);
        assertThrows(() => new Headers({ name: '\ud800' }), TypeError);
        assertThrows(() => new Headers().append('name', 'caf€'), TypeError);
    });

    test('accepts Latin-1 values', () => {
        equal(new Headers({ name: 'caféÿ' }).get('name'), 'caféÿ');
    });

    test('strips leading and trailing HTTP whitespace from values', () => {
        const headers = new Headers({
            a: ' \t value \t ',
            b: '\r\n value\r\n',
            c: ' \t\r\n',
            d: 'inner \t space',
        });

        equal(headers.get('a'), 'value');
        equal(headers.get('b'), 'value');
        equal(headers.get('c'), '');
        equal(headers.get('d'), 'inner \t space');
    });

    test('rejects values containing NUL, CR, or LF after normalization', () => {
        for (const value of ['a\0b', 'a\rb', 'a\nb', '\0']) {
            assertThrows(() => new Headers({ name: value }), TypeError, JSON.stringify(value));
        }
    });

    test('validates names and values from every mutation method', () => {
        const headers = new Headers();

        assertThrows(() => headers.append('a b', 'value'), TypeError);
        assertThrows(() => headers.set('name', 'a\nb'), TypeError);
        assertThrows(() => headers.get('a b'), TypeError);
        assertThrows(() => headers.has('a b'), TypeError);
        assertThrows(() => headers.delete('a b'), TypeError);
        headers.set('Name', ' value ');
        equal(headers.get('name'), 'value');
    });
});

describe('Response initialization', () => {
    test('stores ResponseInit headers and keeps explicit content types', () => {
        const response = new Response(new Uint8Array([104, 105]), {
            status: 201,
            statusText: 'Created',
            headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
        });

        equal(response.status, 201);
        equal(response.statusText, 'Created');
        assertEquals(entries(response.headers), [
            ['content-length', '2'],
            ['content-type', 'text/plain'],
        ]);
    });

    test('adds the body type only when no content type was given', () => {
        equal(new Response('text').headers.get('content-type'), 'text/plain;charset=UTF-8');
        equal(new Response(new Uint8Array(1)).headers.get('content-type'), null);
        equal(
            new Response('text', { headers: [['content-type', 'a/b']] }).headers.get(
                'content-type',
            ),
            'a/b',
        );
    });

    test('checks the status before validating header names', () => {
        assertThrows(
            () => new Response(null, { status: 600, headers: { 'a b': 'c' } }),
            RangeError,
        );
        assertThrows(() => new Response(null, { status: 200, headers: { 'a b': 'c' } }), TypeError);
    });

    test('copies buffer source bodies', async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        const view = new DataView(bytes.buffer, 1, 2);
        const fromBytes = new Response(bytes);
        const fromView = new Response(view);
        const fromBuffer = new Response(bytes.buffer);

        bytes[1] = 9;
        assertEquals(new Uint8Array(await fromBytes.arrayBuffer()), new Uint8Array([1, 2, 3]));
        assertEquals(new Uint8Array(await fromView.arrayBuffer()), new Uint8Array([2, 3]));
        assertEquals(new Uint8Array(await fromBuffer.arrayBuffer()), new Uint8Array([1, 2, 3]));
    });

    test('copies the bytes of other typed arrays and of detached views', async () => {
        const words = new Response(new Uint16Array([0x0201, 0x0403]));
        const detached = new Uint8Array([1, 2, 3]);

        structuredClone(detached.buffer, { transfer: [detached.buffer] });

        const empty = new Response(detached);

        assertEquals(new Uint8Array(await words.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
        equal((await empty.arrayBuffer()).byteLength, 0);
    });

    test('makes Response.error() headers immutable', () => {
        assertThrows(() => Response.error().headers.append('a', 'b'), TypeError);
    });
});
