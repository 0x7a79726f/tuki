import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { httpConnection } from '../../harness/http.mjs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('HTTP keep-alive requests do not inherit an earlier request context', async () => {
    const storage = new AsyncLocalStorage();
    const observed = [];
    const server = createServer((request, response) => {
        observed.push(storage.getStore());
        storage.enterWith(request.url);
        response.writeHead(200, { 'Content-Length': '2' });
        response.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = await httpConnection(server.address().port);

    try {
        for (let index = 0; index < 3; index++) {
            equal((await client.request('/' + index)).body.toString(), 'ok');
        }

        equal(observed.length, 3);
        for (const context of observed) equal(context, undefined);
    } finally {
        await client.close();
        await new Promise((resolve) => server.close(resolve));
    }
});
