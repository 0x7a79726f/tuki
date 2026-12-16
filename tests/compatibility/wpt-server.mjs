import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../runner/runtimes.mjs';
import { command, sourceDirectory, sourcePin } from './sources.mjs';

const launcher = path.join(root, 'tests/compatibility/wpt-serve.py');
export const defaultWptHost = 'web-platform.test';

// Every port is assigned by the upstream server so concurrent runs do not collide.
// HTTP/3 servers stay disabled because the runtime has no WebTransport or HTTP/3 client.
function serverConfig(host) {
    const auto = ['auto'];

    return {
        browser_host: host,
        alternate_hosts: { alt: `not-${host}` },
        server_host: '127.0.0.1',
        ports: {
            http: ['auto', 'auto'],
            'http-local': auto,
            'http-public': auto,
            https: ['auto', 'auto'],
            'https-local': auto,
            'https-public': auto,
            h2: auto,
            ws: auto,
            wss: auto,
            'webtransport-h3': auto,
            'websocket-h3': auto,
            dns: auto,
        },
        logging: { level: 'warning', suppress_handler_traceback: true },
    };
}

export async function wptHosts(directory, host) {
    const output = await command('python3', ['-I', launcher, 'hosts', directory, host]);

    return output.split('\n').filter(Boolean);
}

// The upstream server checks only its main host before starting. Check every name so
// a partial hosts file becomes one clear error instead of many cross-origin failures.
async function checkHosts(directory, host) {
    const unresolved = [];

    for (const name of await wptHosts(directory, host)) {
        try {
            const addresses = await dns.lookup(name, { all: true });

            if (!addresses.some(({ address }) => address === '127.0.0.1')) unresolved.push(name);
        } catch {
            unresolved.push(name);
        }
    }

    if (unresolved.length) {
        throw new Error(
            `WPT host names must resolve to 127.0.0.1: ${unresolved.slice(0, 5).join(', ')}` +
                `${unresolved.length > 5 ? ` and ${unresolved.length - 5} more` : ''}. ` +
                'Add `python3 tests/compatibility/wpt-serve.py hosts <wpt checkout> <host>` ' +
                'entries to the hosts file, or use --wpt-host web-platform.localhost where ' +
                '*.localhost resolves to loopback.',
        );
    }
}

export async function startWptServer(directory, host, temporary) {
    await checkHosts(directory, host);

    const configPath = path.join(temporary, 'wpt-server.json');
    await fs.writeFile(configPath, JSON.stringify(serverConfig(host)));

    const child = spawn('python3', ['-I', launcher, 'serve', directory, configPath], {
        cwd: directory,
        detached: process.platform !== 'win32',
        env: { PATH: process.env.PATH ?? '', PYTHONDONTWRITEBYTECODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-16384);
    });

    const started = await new Promise((resolve, reject) => {
        let stdout = '';
        const timer = setTimeout(() => {
            reject(new Error(`The WPT server did not start within 120 seconds:\n${stderr}`));
        }, 120000);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
            const line = stdout.split('\n').find((item) => item.startsWith('@@TUKI_WPT_SERVER@@'));
            if (!line) return;
            clearTimeout(timer);
            resolve(JSON.parse(line.slice('@@TUKI_WPT_SERVER@@'.length)));
        });
        child.on('exit', (code, signal) => {
            clearTimeout(timer);
            reject(
                new Error(`The WPT server exited (${signal ?? code}) before starting:\n${stderr}`),
            );
        });
    });
    const ca = await fs.readFile(started.caCertificate, 'utf8');

    return {
        host: started.browserHost,
        ports: started.ports,
        ca,
        caFile: started.caCertificate,
        async stop() {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const exited = new Promise((resolve) => child.once('exit', resolve));
            // Closing stdin asks the launcher to stop its upstream server processes.
            child.stdin.end();
            const timer = setTimeout(() => {
                try {
                    if (process.platform === 'win32') child.kill('SIGKILL');
                    else process.kill(-child.pid, 'SIGKILL');
                } catch {
                    // The process group already exited.
                }
            }, 15000);
            await exited;
            clearTimeout(timer);
        },
    };
}

// The origin that serves a test URL. `.h2.` tests use the HTTP/2 server and `.https.`
// tests the HTTPS server, following the upstream test naming rules.
export function wptOrigin(server, file) {
    const name = path.posix.basename(file);

    if (/\.h2(?:\.|$)/.test(name)) return `https://${server.host}:${server.ports.h2[0]}`;
    if (/\.https(?:\.|$)/.test(name)) return `https://${server.host}:${server.ports.https[0]}`;

    return `http://${server.host}:${server.ports.http[0]}`;
}

function fetchHttp2Resource(server, target, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason);
            return;
        }
        const session = http2.connect(target.origin, {
            ca: server.ca,
            checkServerIdentity: () => undefined,
        });
        let settled = false;
        const finish = (error, body) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', abort);
            if (error) {
                session.destroy();
                reject(error);
            } else {
                session.close();
                resolve(body);
            }
        };
        const abort = () => finish(signal.reason);
        session.on('error', finish);
        session.on('close', () => finish(new Error('WPT HTTP/2 session closed prematurely')));
        signal?.addEventListener('abort', abort, { once: true });

        const request = session.request({
            ':method': 'GET',
            ':path': target.pathname + target.search,
            'user-agent': 'tuki-compatibility',
        });
        let status;
        const chunks = [];
        request.on('response', (headers) => {
            status = headers[':status'];
        });
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('error', finish);
        request.on('close', () => finish(new Error('WPT HTTP/2 stream closed prematurely')));
        request.on('end', () => {
            if (status !== 200) {
                finish(new Error(`WPT resource ${target.pathname} returned ${status}`));
                return;
            }
            finish(null, Buffer.concat(chunks).toString('utf8'));
        });
        request.end();
    });
}

// Read a resource through the upstream server so `.sub.` substitutions and Python
// handlers produce the same response a browser would receive.
export function fetchWptResource(server, url, signal) {
    const target = new URL(url);
    if (
        target.protocol === 'https:' &&
        server.ports.h2?.some((port) => Number(port) === Number(target.port || 443))
    ) {
        return fetchHttp2Resource(server, target, signal);
    }
    const client = target.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
        const request = client.get(
            target,
            {
                ca: server.ca,
                // The pregenerated upstream certificate names only web-platform.test hosts.
                // The CA stays pinned, and the server listens only on loopback.
                checkServerIdentity: () => undefined,
                signal,
                headers: { 'user-agent': 'tuki-compatibility' },
            },
            (response) => {
                const chunks = [];
                response.on('data', (chunk) => chunks.push(chunk));
                response.on('error', reject);
                response.on('end', () => {
                    if (response.statusCode !== 200) {
                        reject(
                            new Error(
                                `WPT resource ${target.pathname} returned ${response.statusCode}`,
                            ),
                        );
                        return;
                    }
                    resolve(Buffer.concat(chunks).toString('utf8'));
                });
            },
        );
        request.on('error', reject);
    });
}

// `node tests/compatibility/wpt-server.mjs hosts [host]` prints the names that must resolve
// to 127.0.0.1, for a hosts file or the `--add-host` options of an isolated container.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const [action, host = defaultWptHost] = process.argv.slice(2);

    if (action !== 'hosts') {
        console.error('Usage: node tests/compatibility/wpt-server.mjs hosts [host]');
        process.exit(2);
    }

    const directory = sourceDirectory(await sourcePin('wpt'));

    for (const name of await wptHosts(directory, host)) console.log(name);
}
