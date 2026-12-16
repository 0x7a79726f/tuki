import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export function execute(executable, arguments_, options = {}) {
    const {
        cwd,
        env = process.env,
        timeout = 10000,
        maxOutput = 1024 * 1024,
        signal,
        stdin = 'ignore',
    } = options;

    return new Promise((resolve) => {
        let stdout = '';

        let stderr = '';

        let size = 0;

        let failure;

        let settled = false;
        let terminating = false;
        let cleanup = Promise.resolve();

        const stdoutDecoder = new StringDecoder('utf8');

        const stderrDecoder = new StringDecoder('utf8');

        const child = spawn(executable, arguments_, {
            cwd,
            env,
            stdio: [stdin, 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            windowsHide: true,
            shell: false,
        });

        const terminate = () => {
            if (terminating || settled || !child.pid) return;
            terminating = true;
            clearTimeout(timer);
            if (process.platform === 'win32') {
                // taskkill also terminates descendants holding inherited pipes open.
                const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                    stdio: 'ignore',
                    windowsHide: true,
                });
                cleanup = new Promise((done) => {
                    let finished = false;
                    const finish = (fallback) => {
                        if (finished) return;
                        finished = true;
                        clearTimeout(deadline);
                        if (fallback) child.kill('SIGKILL');
                        done();
                    };
                    // Never leave a hung cleanup utility behind or launch another one.
                    const deadline = setTimeout(() => {
                        killer.kill('SIGKILL');
                        finish(true);
                        child.stdout.destroy();
                        child.stderr.destroy();
                    }, 5000);
                    killer.once('error', () => finish(true));
                    killer.once('close', (code) => finish(code !== 0));
                });
            } else {
                try {
                    process.kill(-child.pid, 'SIGKILL');
                } catch (error) {
                    if (error.code !== 'ESRCH') child.kill('SIGKILL');
                }
            }
        };

        const timer = setTimeout(() => {
            failure ??= 'timeout';
            terminate();
        }, timeout);
        const abort = () => {
            failure ??= 'cancelled';
            terminate();
        };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        function collect(channel, chunk) {
            const remaining = Math.max(0, maxOutput - size);
            size += chunk.length;

            const decoder = channel === 'stdout' ? stdoutDecoder : stderrDecoder;

            const text = decoder.write(chunk.subarray(0, remaining));
            if (channel === 'stdout') stdout += text;
            else stderr += text;
            if (size > maxOutput) {
                failure ??= 'output-limit';
                terminate();
            }
        }
        child.stdout.on('data', (chunk) => collect('stdout', chunk));
        child.stderr.on('data', (chunk) => collect('stderr', chunk));
        child.on('error', (error) => {
            failure ??= `spawn: ${error.message}`;
        });
        child.on('close', async (code, exitSignal) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            await cleanup;
            stdout += stdoutDecoder.end();
            stderr += stderrDecoder.end();
            resolve({ code, signal: exitSignal, stdout, stderr, failure });
        });
    });
}

export function processFailure(output) {
    if (output.failure) return output.failure;
    if (output.signal) return `signal: ${output.signal}`;
    if (output.code === 101 && /panicked|panic/i.test(output.stderr)) return 'rust-panic';
    if (/Unhandled promise rejection|UnhandledPromiseRejection/.test(output.stderr))
        return 'unhandled-rejection';
    if (
        output.code !== 0 &&
        /(?:^|\n)(?:Error|TypeError|RangeError|SyntaxError|ReferenceError):/.test(output.stderr)
    )
        return 'uncaught-exception';
    if (output.code !== 0) return `exit: ${output.code}`;

    return null;
}

export function parseProtocol(output, { filtered = false } = {}) {
    const records = [];

    for (const line of output.stdout.split(/\r?\n/)) {
        if (!line.startsWith('@@TUKI_TEST@@')) continue;

        try {
            records.push(JSON.parse(line.slice('@@TUKI_TEST@@'.length)));
        } catch {
            throw new Error('Malformed test record');
        }
    }

    const start = records.shift();

    const completion = records.pop();
    if (start?.type !== 'start' || completion?.type !== 'complete') {
        throw new Error('Missing test completion record');
    }
    if (
        !Number.isSafeInteger(start.count) ||
        start.count < 1 ||
        completion.count !== start.count ||
        completion.selected !== records.length ||
        records.length > start.count ||
        (!filtered && completion.selected !== start.count)
    ) {
        throw new Error('Invalid test completion counts');
    }

    const ids = new Set();

    const names = new Set();

    for (const record of records) {
        if (
            record.type !== 'result' ||
            !Number.isSafeInteger(record.id) ||
            record.id < 0 ||
            record.id >= start.count ||
            ids.has(record.id) ||
            typeof record.name !== 'string' ||
            !record.name ||
            names.has(record.name) ||
            (record.error !== undefined && typeof record.error !== 'string') ||
            !['pass', 'fail', 'skip', 'xfail', 'xpass'].includes(record.status) ||
            (['skip', 'xfail', 'xpass'].includes(record.status) &&
                (typeof record.reason !== 'string' || !record.reason))
        ) {
            throw new Error('Invalid or duplicate test result');
        }
        ids.add(record.id);
        names.add(record.name);
    }

    return records;
}
