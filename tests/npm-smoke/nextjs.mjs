// Builds and serves the App Router fixture in ./nextjs with the runtime running this script.
// A `node` shim on PATH and Next's own process.execPath both point at that runtime, and the
// fixture records which runtime evaluated each page, so a silent Node.js fallback fails.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const smokeRoot = path.dirname(fileURLToPath(import.meta.url));
const runtime = process.versions.tuki === undefined ? 'node' : 'tuki';
const nextBin = require.resolve('next/dist/bin/next');

function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

async function check(name, operation) {
    try {
        report(name, await operation());
    } catch (error) {
        report(name, { error: `${error.name}: ${error.message.split('\n')[0]}` });
    }
}

async function freePort() {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const { port } = server.address();
    server.close();
    await once(server, 'close');

    return port;
}

async function createProject() {
    // The project lives next to the smoke node_modules so `next` and React resolve normally.
    const work = await fs.mkdtemp(path.join(smokeRoot, '.nextjs-'));
    await fs.cp(path.join(smokeRoot, 'nextjs'), work, { recursive: true });

    const bin = path.join(work, '.bin');
    await fs.mkdir(bin);

    let shim;

    if (process.platform === 'win32') {
        // Turbopack starts loaders with Rust's Command, which only finds .exe files on
        // PATH, so the shim is the runtime itself rather than a .cmd script.
        shim = path.join(bin, 'node.exe');
        await fs.link(process.execPath, shim).catch(() => fs.copyFile(process.execPath, shim));
    } else {
        const script = path.join(bin, 'node');
        await fs.writeFile(script, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
        await fs.chmod(script, 0o755);
    }

    const env = {
        ...process.env,
        PATH: bin + path.delimiter + process.env.PATH,
        NEXT_TELEMETRY_DISABLED: '1',
        TUKI_NEXT_RUNTIME_LOG: path.join(work, 'runtime.log'),
    };

    return { work, env, shim };
}

function run(arguments_, project, options = {}) {
    const child = spawn(process.execPath, [nextBin, ...arguments_], {
        cwd: project.work,
        env: project.env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        output += chunk;
        options.onOutput?.(output);
    });
    child.stderr.on('data', (chunk) => {
        output += chunk;
    });

    const exited = new Promise((resolve) => {
        child.on('close', (code, signal) => resolve({ code, signal, output }));
    });

    return { child, exited, output: () => output };
}

async function build(project) {
    const result = await run(['build', '--turbopack'], project).exited;

    if (result.code !== 0) {
        process.stderr.write(result.output);
        throw new Error(`next build exited with ${result.code ?? result.signal}`);
    }

    const prerendered = path.join(project.work, '.next/server/app');
    const files = ['static.html', 'items/one.html', 'items/two.html'];
    const exists = await Promise.all(
        files.map((file) =>
            fs.access(path.join(prerendered, file)).then(
                () => true,
                () => false,
            ),
        ),
    );

    return {
        turbopack: /Turbopack/.test(result.output),
        prerendered: Object.fromEntries(files.map((file, index) => [file, exists[index]])),
    };
}

async function start(project) {
    const port = await freePort();
    let resolveReady;
    const ready = new Promise((resolve) => {
        resolveReady = resolve;
    });
    const server = run(['start', '--port', String(port), '--hostname', '127.0.0.1'], project, {
        onOutput: (output) => {
            if (/Ready in/.test(output)) resolveReady();
        },
    });

    const failed = server.exited.then((result) => {
        throw new Error(`next start exited early with ${result.code}: ${result.output}`);
    });

    await Promise.race([ready, failed]);
    failed.catch(() => {});

    return { server, origin: `http://127.0.0.1:${port}` };
}

async function stop(server) {
    server.child.kill('SIGTERM');
    await server.exited;
}

async function runtimeRecords(project) {
    const text = await fs.readFile(project.env.TUKI_NEXT_RUNTIME_LOG, 'utf8').catch(() => '');
    // Processes started through the Windows shim run this executable under another name.
    const isShim = (execPath) =>
        project.shim !== undefined && execPath.toLowerCase() === project.shim.toLowerCase();

    return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .map((record) =>
            isShim(record.execPath) ? { ...record, execPath: process.execPath } : record,
        );
}

function summarize(records, labels) {
    const selected = records.filter((record) => labels.includes(record.label));

    return {
        labels: [...new Set(selected.map((record) => record.label))].sort(),
        sameRuntime: selected.length > 0 && selected.every((record) => record.runtime === runtime),
        sameExecutable: selected.every((record) => record.execPath === process.execPath),
        separateProcess: selected.some((record) => record.pid !== process.pid),
        workerThread: selected.some((record) => !record.isMainThread),
    };
}

const project = await createProject();

try {
    await check('swc native bindings load through Node-API', async () => {
        const { loadBindings } = require('next/dist/build/swc');
        const bindings = await loadBindings();

        return { isWasm: bindings.isWasm, transform: typeof bindings.transform };
    });

    await check('production build with Turbopack', () => build(project));

    const buildRecords = await runtimeRecords(project);

    await check('static generation runs on worker threads of this runtime', () =>
        summarize(buildRecords, ['static', 'item:one', 'item:two']),
    );
    await check('Turbopack loaders run in child processes of this runtime', () =>
        summarize(buildRecords, ['loader']),
    );

    const { server, origin } = await start(project);

    try {
        await check('server rendering with a client component', async () => {
            const response = await fetch(`${origin}/`);
            const html = await response.text();

            return {
                status: response.status,
                proxyHeader: response.headers.get('x-proxy') === runtime,
                greeting: html.includes('hello from a server component'),
                proxySeen: html.includes('<p id="proxy">yes</p>'),
                runtime: html.includes(`<p id="runtime">${runtime}</p>`),
                counter: /count:(<!-- -->)?41/.test(html),
                script: /<script src="\/_next\/static\/chunks\/[^"]+\.js"/.test(html),
            };
        });

        await check('React Server Components payload', async () => {
            const response = await fetch(`${origin}/`, { headers: { RSC: '1' } });
            const payload = await response.text();

            return {
                status: response.status,
                contentType: response.headers.get('content-type'),
                greeting: payload.includes('hello from a server component'),
                // Client components appear as "I" (import) rows that name their chunks.
                clientReference: /^\w+:I\[/m.test(payload),
            };
        });

        await check('static and generated pages', async () => {
            const pages = ['/static', '/items/one', '/items/two', '/items/three', '/old-static'];
            const results = {};

            for (const page of pages) {
                const response = await fetch(`${origin}${page}`);
                const html = await response.text();
                const match = /<p id="(static|item)">([^<]*(?:<!-- -->[^<]*)*)<\/p>/.exec(html);
                const message = /<p id="message">([^<]*)<\/p>/.exec(html);

                results[page] = {
                    status: response.status,
                    text: match?.[2].replaceAll('<!-- -->', '') ?? null,
                    message: message?.[1] ?? null,
                };
            }

            return results;
        });

        await check('route handlers', async () => {
            const get = await fetch(`${origin}/api/runtime?name=tuki`);
            const post = await fetch(`${origin}/api/runtime`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ value: [1, 2, 3] }),
            });
            const getBody = await get.json();

            return {
                get: {
                    status: get.status,
                    query: getBody.query,
                    proxy: getBody.proxy,
                    runtime: getBody.runtime === runtime,
                },
                post: { status: post.status, body: await post.json() },
            };
        });

        await check('client chunks are served', async () => {
            const html = await (await fetch(`${origin}/`)).text();
            const chunk = /<script src="(\/_next\/static\/chunks\/[^"]+\.js)"/.exec(html)?.[1];
            const response = await fetch(`${origin}${chunk}`);

            return {
                status: response.status,
                javascript: /javascript/.test(response.headers.get('content-type')),
            };
        });
    } finally {
        await stop(server);
    }

    await check('server rendering runs in the production server of this runtime', async () =>
        summarize(await runtimeRecords(project), ['ssr', 'route']),
    );
} finally {
    await fs.rm(project.work, { recursive: true, force: true });
}
