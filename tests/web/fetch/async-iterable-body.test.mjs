import { Readable } from 'node:stream';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

async function* chunks(...values) {
    for (const value of values) yield value;
}

test('Response reads an async iterable body of bytes and strings', async () => {
    const response = new Response(chunks(new Uint8Array([104, 105]), '', ' there'));

    equal(response.headers.get('content-type'), null);
    equal(response.body instanceof ReadableStream, true);
    equal(await response.text(), 'hi there');
});

test('Request reads a Node Readable body when duplex is half', async () => {
    const body = Readable.from([Buffer.from('{"value":'), Buffer.from('[1,2,3]}')]);
    const request = new Request('http://localhost/', { method: 'POST', body, duplex: 'half' });

    const parsed = await request.json();

    equal(parsed.value.join(), '1,2,3');
});

test('Request requires duplex for an async iterable body', () => {
    assertThrows(
        () => new Request('http://localhost/', { method: 'POST', body: chunks('x') }),
        TypeError,
    );
});

test('an async iterable body rejects chunks that are not strings or bytes', async () => {
    const response = new Response(chunks({ not: 'bytes' }));
    let failure;

    try {
        await response.text();
    } catch (error) {
        failure = error;
    }

    equal(failure instanceof TypeError, true);
});

test('cancelling the body closes the async iterator', async () => {
    let closed = false;
    async function* endless() {
        try {
            while (true) yield new Uint8Array([1]);
        } finally {
            closed = true;
        }
    }
    const response = new Response(endless());
    const reader = response.body.getReader();

    await reader.read();
    await reader.cancel();

    equal(closed, true);
});
