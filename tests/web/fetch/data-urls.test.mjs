import { test, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

test('data URLs decode percent-encoded bytes and retain the request URL', async () => {
    const url = 'data:text/plain,Hello%20World%23';
    const response = await fetch(`${url}#fragment`);

    equal(response.status, 200);
    equal(response.statusText, 'OK');
    equal(response.url, url);
    equal(response.redirected, false);
    equal(response.headers.get('content-type'), 'text/plain');
    equal(await response.text(), 'Hello World#');
});

test('data URLs use the standard default MIME type and parse parameters', async () => {
    const defaultResponse = await fetch('data:,plain%20text');
    equal(defaultResponse.headers.get('content-type'), 'text/plain;charset=US-ASCII');
    equal(await defaultResponse.text(), 'plain text');

    const typedResponse = await fetch('data:;charset=utf-8,%E2%9C%93');
    equal(typedResponse.headers.get('content-type'), 'text/plain;charset=utf-8');
    equal(await typedResponse.text(), '✓');

    const invalidType = await fetch('data:not-a-media-type,body');
    equal(invalidType.headers.get('content-type'), 'text/plain;charset=US-ASCII');
});

test('data URLs forgivingly decode base64 after percent decoding', async () => {
    const response = await fetch('data:application/octet-stream;base64,SGVsbG8%3D');

    equal(response.headers.get('content-type'), 'application/octet-stream');
    equal([...(await response.bytes())].join(','), '72,101,108,108,111');

    const whitespace = await fetch('data:text/plain;base64,SG%20Vs%0AbG8');
    equal(await whitespace.text(), 'Hello');
});

test('malformed data URLs reject', async () => {
    await assertRejects(() => fetch('data:text/plain'), { name: 'TypeError' });
    await assertRejects(() => fetch('data:text/plain;base64,SGVsbG8==='), {
        name: 'TypeError',
    });
});

test('data URL HEAD responses have no body', async () => {
    const response = await fetch('data:text/plain,hello', { method: 'HEAD' });

    equal(response.status, 200);
    equal(response.headers.get('content-type'), 'text/plain');
    equal(response.body, null);
    equal(await response.text(), '');
});

test('data URLs handle whitespace, empty bodies and arbitrary bytes', async () => {
    const typed = await fetch('data: ;charset=utf-8,hello');
    equal(typed.headers.get('content-type'), 'text/plain;charset=utf-8');

    const base64 = await fetch('data:text/plain; BASE64 ,SGVsbG8');
    equal(await base64.text(), 'Hello');

    const empty = await fetch('data:,');
    equal(await empty.text(), '');

    const escapes = await fetch('data:,a%zz%');
    equal(await escapes.text(), 'a%zz%');

    const binary = await fetch('data:application/octet-stream,%00%FF');
    equal([...(await binary.bytes())].join(','), '0,255');
});
