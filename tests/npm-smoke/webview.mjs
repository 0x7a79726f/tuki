import { Application } from '@webviewjs/webview';
import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import os from 'node:os';

const app = new Application();
const router = new Hono();

let counter = 0;

// Request logging
router.use('*', async (c, next) => {
    const start = performance.now();

    await next();

    console.log(
        '[hono]',
        c.req.method,
        c.req.path,
        c.res.status,
        `${(performance.now() - start).toFixed(2)}ms`,
    );
});

// Main page
router.get('/', (c) =>
    c.html(`
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>Tuki Desktop</title>
    <link rel="stylesheet" href="/style.css">
    <script src="/client.js" defer></script>
</head>
<body>
    <h1>Tuki Desktop</h1>
    <p>WebviewJS + Hono + LibJS</p>

    <div class="buttons">
        <button id="info">System info</button>
        <button id="increment">Increment</button>
        <button id="async">Async IPC</button>
        <button id="binary">Binary test</button>
        <button id="exit">Exit</button>
    </div>

    <pre id="output">Ready.</pre>

    <a href="/about">About this application</a>
</body>
</html>
`),
);

// CSS asset
router.get('/style.css', (c) =>
    c.body(
        `
    * {
        box-sizing: border-box;
    }

    body {
        font-family: system-ui, sans-serif;
        max-width: 720px;
        margin: 60px auto;
        padding: 24px;
        background: #181818;
        color: #eeeeee;
    }

    h1 {
        font-size: 36px;
        margin-bottom: 8px;
    }

    p {
        color: #aaaaaa;
    }

    button {
        background: #303030;
        border: 1px solid #444444;
        color: white;
        padding: 10px 16px;
        border-radius: 6px;
        cursor: pointer;
    }

    button:hover {
        background: #404040;
    }

    .buttons {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin: 24px 0;
    }

    pre {
        background: #222222;
        border: 1px solid #333333;
        padding: 20px;
        min-height: 180px;
        overflow: auto;
        border-radius: 8px;
    }

    a {
        color: #aaaaaa;
    }
`,
        200,
        {
            'Content-Type': 'text/css; charset=utf-8',
        },
    ),
);

// Browser-side JavaScript asset
router.get('/client.js', (c) =>
    c.body(
        `
    const output = document.querySelector("#output");

    function show(data) {
        output.textContent = JSON.stringify(data, null, 2);
    }

    function bind(id, handler) {
        document.getElementById(id).onclick = async () => {
            try {
                show(await handler());
            } catch (error) {
                output.textContent = error.stack || error.message;
            }
        };
    }

    bind("info", async () => {
        return await (await fetch("/api/info")).json();
    });

    bind("increment", async () => {
        return await (await fetch("/api/counter", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ amount: 1 }),
        })).json();
    });

    bind("async", async () => {
        return await window.native.testAsync();
    });

    bind("binary", async () => {
        const response = await fetch("/api/binary");
        const buffer = await response.arrayBuffer();

        return {
            bytes: Array.from(new Uint8Array(buffer)),
            length: buffer.byteLength,
        };
    });

    bind("exit", async () => {
        await window.native.exit();
    });
`,
        200,
        {
            'Content-Type': 'application/javascript; charset=utf-8',
        },
    ),
);

// JSON API
router.get('/api/info', (c) =>
    c.json({
        runtime: 'Tuki',
        versions: process.versions,
        platform: process.platform,
        arch: process.arch,
        hostname: os.hostname(),
        uptime: process.uptime(),
        memory: process.memoryUsage(),
    }),
);

// POST body parsing and mutable state
router.post('/api/counter', async (c) => {
    const { amount } = await c.req.json();

    if (!Number.isSafeInteger(amount)) {
        return c.json({ error: 'Invalid amount' }, 400);
    }

    counter += amount;

    return c.json({ counter });
});

// Binary response
router.get('/api/binary', () => {
    return new Response(new Uint8Array([0, 127, 128, 255]), {
        headers: {
            'Content-Type': 'application/octet-stream',
        },
    });
});

// Asynchronous filesystem operation
router.get('/api/source', async (c) => {
    const source = await readFile(new URL(import.meta.url), 'utf8');

    return c.text(source);
});

// Navigation
router.get('/about', (c) =>
    c.html(`
    <html>
    <head>
        <link rel="stylesheet" href="/style.css">
    </head>
    <body>
        <h1>About</h1>
        <p>This desktop application runs on Tuki.</p>
        <p>There is no HTTP server listening on any port.</p>
        <a href="/">Go back</a>
    </body>
    </html>
`),
);

router.notFound((c) => c.text('Not found', 404));

// Native window
const win = app.createBrowserWindow({
    title: 'Tuki Desktop',
    width: 900,
    height: 640,
});

// Custom protocol
win.registerProtocol('app', async (request) => {
    return await router.fetch(request);
});

// Native webview
const webview = win.createWebview({
    url: 'app://localhost/',
});

// Promise-based IPC
webview.expose('native', {
    async testAsync() {
        console.log('[ipc] Async request received');

        await new Promise((resolve) => setTimeout(resolve, 500));

        return {
            success: true,
            timestamp: Date.now(),
            counter,
        };
    },

    exit() {
        setTimeout(() => app.exit(), 0);
        return true;
    },
});

// Shutdown handling
app.on('application-close-requested', () => {
    console.log('[webview] Application closed');
    app.exit();
});

console.log('[PASS] Native addon loaded');
console.log('[PASS] Native window created');
console.log('[PASS] Custom protocol registered');
console.log('[PASS] Webview created');
console.log('[PASS] IPC registered');

await fetch('https://github.com/tukijs.png')
    .then((res) => res.arrayBuffer())
    .then((buffer) => win.setWindowIcon(new Uint8Array(buffer)));

console.log('[PASS] Window icon set');

app.run();

console.log('[PASS] Event pump started');
