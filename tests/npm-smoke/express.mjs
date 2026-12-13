import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Middleware
app.use((req, res, next) => {
    res.setHeader('X-Runtime', 'Tuki');
    next();
});

// Basic routing
app.get('/', (req, res) => {
    res.send('Hello from Tuki!');
});

// JSON response
app.get('/json', (req, res) => {
    res.json({ runtime: 'tuki', success: true });
});

// Route parameters and query strings
app.get('/users/:id', (req, res) => {
    res.json({
        id: req.params.id,
        name: req.query.name,
    });
});

// JSON body parsing
app.post('/echo', (req, res) => {
    res.status(201).json(req.body);
});

// URL-encoded body parsing
app.post('/form', (req, res) => {
    res.json(req.body);
});

// Cookies
app.get('/cookie', (req, res) => {
    res.cookie('session', 'tuki', {
        httpOnly: true,
        maxAge: 60000,
    });

    res.send('OK');
});

// Redirects
app.get('/redirect', (req, res) => {
    res.redirect('/json');
});

// Asynchronous handler
app.get('/async', async (req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    res.json({ done: true });
});

// Streaming response
app.get('/stream', (req, res) => {
    res.type('text/plain');
    Readable.from(['Hello ', 'from ', 'Tuki!']).pipe(res);
});

// Binary response
app.get('/binary', (req, res) => {
    res.type('application/octet-stream');
    res.send(Buffer.from([0, 127, 128, 255]));
});

// Large response
app.get('/large', (req, res) => {
    res.send('x'.repeat(1024 * 1024));
});

// Error handling
app.get('/error', (req, res, next) => {
    next(new Error('Test error'));
});

app.use((err, req, res, next) => {
    res.status(500).json({ error: err.message });
});

const server = app.listen(0, '127.0.0.1');

await once(server, 'listening');

const base = `http://127.0.0.1:${server.address().port}`;

console.log('[express] Listening on', base);

async function test(name, fn) {
    await fn();
    console.log(`[PASS] ${name}`);
}

try {
    await test('Basic routing', async () => {
        const res = await fetch(base);
        assert.equal(await res.text(), 'Hello from Tuki!');
        assert.equal(res.headers.get('x-runtime'), 'Tuki');
    });

    await test('JSON response', async () => {
        const res = await fetch(`${base}/json`);
        assert.deepEqual(await res.json(), {
            runtime: 'tuki',
            success: true,
        });
    });

    await test('Route parameters and query strings', async () => {
        const res = await fetch(`${base}/users/42?name=Twilight`);
        assert.deepEqual(await res.json(), {
            id: '42',
            name: 'Twilight',
        });
    });

    await test('JSON body parsing', async () => {
        const body = { name: 'Twilight', runtime: 'tuki' };

        const res = await fetch(`${base}/echo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });

        assert.equal(res.status, 201);
        assert.deepEqual(await res.json(), body);
    });

    await test('URL-encoded body parsing', async () => {
        const res = await fetch(`${base}/form`, {
            method: 'POST',
            body: new URLSearchParams({
                name: 'Twilight',
                runtime: 'tuki',
            }),
        });

        assert.deepEqual(await res.json(), {
            name: 'Twilight',
            runtime: 'tuki',
        });
    });

    await test('Cookies', async () => {
        const res = await fetch(`${base}/cookie`);
        const cookie = res.headers.get('set-cookie');

        assert.ok(cookie.includes('session=tuki'));
        assert.ok(cookie.includes('HttpOnly'));
        await res.text();
    });

    await test('Redirects', async () => {
        const res = await fetch(`${base}/redirect`);

        assert.equal(res.redirected, true);
        assert.equal((await res.json()).runtime, 'tuki');
    });

    await test('Async handler', async () => {
        const res = await fetch(`${base}/async`);
        assert.deepEqual(await res.json(), { done: true });
    });

    await test('Streaming response', async () => {
        const res = await fetch(`${base}/stream`);
        assert.equal(await res.text(), 'Hello from Tuki!');
    });

    await test('Binary response', async () => {
        const res = await fetch(`${base}/binary`);
        const data = Buffer.from(await res.arrayBuffer());

        assert.ok(data.equals(Buffer.from([0, 127, 128, 255])));
    });

    await test('Large response', async () => {
        const res = await fetch(`${base}/large`);
        assert.equal(await res.text(), 'x'.repeat(1024 * 1024));
    });

    await test('Error handling', async () => {
        const res = await fetch(`${base}/error`);

        assert.equal(res.status, 500);
        assert.deepEqual(await res.json(), {
            error: 'Test error',
        });
    });

    await test('404 response', async () => {
        const res = await fetch(`${base}/nonexistent`);
        assert.equal(res.status, 404);
        await res.text();
    });

    await test('Concurrent requests', async () => {
        const results = await Promise.all(
            Array.from({ length: 100 }, async (_, i) => {
                const res = await fetch(`${base}/users/${i}`);
                return (await res.json()).id;
            }),
        );

        assert.deepEqual(
            results,
            Array.from({ length: 100 }, (_, i) => String(i)),
        );
    });

    console.log('All Express tests passed.');
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
    });

    console.log('[express] Server closed');
}
