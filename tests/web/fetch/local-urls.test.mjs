// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

test('blob URLs retain content type, length, bytes and ranges', async () => {
    const url = URL.createObjectURL(new Blob(['hello world'], { type: 'text/plain' }));
    try {
        const response = await fetch(url + '#fragment');
        equal(response.status, 200);
        equal(response.headers.get('content-type'), 'text/plain');
        equal(response.headers.get('content-length'), '11');
        equal(await response.text(), 'hello world');
        const partial = await fetch(url, { headers: { range: 'bytes=6-10' } });
        equal(partial.status, 206);
        equal(partial.headers.get('content-range'), 'bytes 6-10/11');
        equal(await partial.text(), 'world');
        await assertRejects(() => fetch(url, { method: 'POST' }), { name: 'TypeError' });
        const started = fetch(url);
        URL.revokeObjectURL(url);
        equal(await (await started).text(), 'hello world');
        await assertRejects(() => fetch(url), { name: 'TypeError' });
    } finally {
        URL.revokeObjectURL(url);
    }
});

test('blob URL responses have an empty Content-Type for untyped blobs', async () => {
    const url = URL.createObjectURL(new Blob(['hello world']));
    try {
        const response = await fetch(url);
        equal(response.headers.get('content-type'), '');
        equal(await response.text(), 'hello world');
        const partial = await fetch(url, { headers: { range: 'bytes=0-4' } });
        equal(partial.headers.get('content-type'), '');
        equal([...partial.headers.keys()].join(), 'content-length,content-range,content-type');
    } finally {
        URL.revokeObjectURL(url);
    }
});

test('revoking a blob URL with a fragment leaves the URL usable', async () => {
    const url = URL.createObjectURL(new Blob(['hello world']));
    try {
        URL.revokeObjectURL(`${url}#fragment`);
        equal(await (await fetch(url)).text(), 'hello world');
    } finally {
        URL.revokeObjectURL(url);
    }
    await assertRejects(() => fetch(url), { name: 'TypeError' });
});

test('file URLs support streaming GET, HEAD, ranges and abort', async () => {
    const url = new URL('./fixtures/local file.txt', import.meta.url);
    const response = await fetch(url);
    equal(response.status, 200);
    equal(response.headers.get('content-type'), 'text/plain');
    equal(await response.text(), 'hello from disk\n');
    const head = await fetch(url, { method: 'HEAD' });
    equal(head.body, null);
    equal(head.headers.get('content-length'), '16');
    const range = await fetch(url, { headers: { range: 'bytes=0-4' } });
    equal(range.status, 206);
    equal(await range.text(), 'hello');
    await assertRejects(() => fetch(new URL('./not-present.txt', import.meta.url)), {
        name: 'TypeError',
    });
    const controller = new AbortController();
    controller.abort();
    await assertRejects(() => fetch(url, { signal: controller.signal }), { name: 'AbortError' });
    await assertRejects(() => fetch(url, { method: 'POST' }), { name: 'TypeError' });
});
