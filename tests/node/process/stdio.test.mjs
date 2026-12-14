// META: {"mode": "differential", "timeout": 30000}
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function fixture(run) {
    const directory = mkdtempSync(join(tmpdir(), 'tuki-stdio-'));
    try {
        return run(directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

for (const name of ['stdout', 'stderr']) {
    test(`${name} writes every redirected line before explicit exit`, () => {
        fixture((directory) => {
            const output = join(directory, 'output');
            const descriptor = openSync(output, 'w');
            let result;
            try {
                const stdio = ['ignore', 'ignore', 'ignore'];
                stdio[name === 'stdout' ? 1 : 2] = descriptor;
                result = spawnSync(
                    process.execPath,
                    [
                        '-e',
                        `
                    for (let index = 0; index < 100; index++) {
                        process.${name}.write('Line ' + index + '\\n');
                    }
                    process.exit(1);
                    `,
                    ],
                    { stdio },
                );
            } finally {
                closeSync(descriptor);
            }
            equal(result.status, 1);
            equal(
                readFileSync(output, 'utf8'),
                Array.from({ length: 100 }, (_, index) => `Line ${index}\n`).join(''),
            );
        });
    });

    test(`${name} completes large file writes inline and defers callbacks`, () => {
        fixture((directory) => {
            const output = join(directory, 'output');
            const report = join(directory, 'report');
            const descriptor = openSync(output, 'w');
            let result;
            try {
                const stdio = ['ignore', 'ignore', 'ignore'];
                stdio[name === 'stdout' ? 1 : 2] = descriptor;
                result = spawnSync(
                    process.execPath,
                    [
                        '-e',
                        `
                    import { writeFileSync } from 'node:fs';
                    const stream = process.${name};
                    const events = [];
                    stream.on('drain', () => events.push('drain'));
                    const accepted = stream.write('x'.repeat(1024 * 1024), () => {
                        events.push('first');
                    });
                    stream.write('last', () => events.push('last'));
                    if (!accepted || stream.writableLength !== 0 || events.length !== 0) {
                        throw new Error('synchronous completion');
                    }
                    process.exitCode = 7;
                    process.on('exit', (code) => {
                        stream.write('exit');
                        writeFileSync(${JSON.stringify(report)}, JSON.stringify([code, events]));
                    });
                    `,
                    ],
                    { stdio },
                );
            } finally {
                closeSync(descriptor);
            }
            equal(result.status, 7);
            equal(readFileSync(output, 'utf8'), 'x'.repeat(1024 * 1024) + 'lastexit');
            equal(readFileSync(report, 'utf8'), '[7,["first","last"]]');
        });
    });

    test(`${name} drains large ordered pipe output on natural termination`, () => {
        const result = spawnSync(
            process.execPath,
            [
                '-e',
                `
            const stream = process.${name};
            for (let index = 0; index < 128; index++) {
                stream.write(String(index) + ':' + 'x'.repeat(16384) + '\\n');
            }
            stream.write(new Uint8Array([0, 255, 10]));
            process.exitCode = '9';
            `,
            ],
            { maxBuffer: 8 * 1024 * 1024 },
        );
        equal(result.status, 9);
        const expected = Array.from(
            { length: 128 },
            (_, index) => `${index}:${'x'.repeat(16384)}\n`,
        ).join('');
        const output = result[name];
        equal(output.subarray(0, -3).toString(), expected);
        equal(output.subarray(-3).toString('hex'), '00ff0a');
    });

    test(`${name} reports broken pipes through callbacks before the error event`, async () => {
        const directory = mkdtempSync(join(tmpdir(), 'tuki-stdio-'));
        const script = join(directory, 'main.mjs');
        const report = join(directory, 'report');
        writeFileSync(
            script,
            `
            import { writeFileSync } from 'node:fs';
            const stream = process.${name};
            const events = [];
            stream.on('error', (error) => {
                events.push('error:' + error.code);
                writeFileSync(${JSON.stringify(report)}, JSON.stringify(events));
            });
            stream.write('x'.repeat(8 * 1024 * 1024), (error) => {
                events.push('first:' + error.code + ':' + (error instanceof Error));
            });
            stream.write('tail', (error) => events.push('second:' + error.code));
            `,
        );
        const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
        const closed = once(child, 'close');
        child[name].destroy();
        child[name === 'stdout' ? 'stderr' : 'stdout'].resume();
        try {
            equal((await closed)[0], 0);
            equal(
                readFileSync(report, 'utf8'),
                '["first:EPIPE:true","second:EPIPE","error:EPIPE"]',
            );
        } finally {
            child.kill();
            rmSync(directory, { recursive: true, force: true });
        }
    });

    for (const mode of ['natural', 'explicit', 'timer', 'unref']) {
        const forced = mode === 'explicit' || mode === 'timer';
        test(`${name} handles pending pipe writes on ${mode} shutdown`, async () => {
            const directory = mkdtempSync(join(tmpdir(), 'tuki-stdio-'));
            const report = join(directory, 'report');
            const script = join(directory, 'main.mjs');
            const size = 8 * 1024 * 1024;
            let shutdown = '';
            if (mode === 'explicit') shutdown = 'process.exit();';
            else if (mode === 'timer') shutdown = 'setTimeout(() => process.exit(), 10);';
            else if (mode === 'unref') shutdown = 'stream.unref();';
            writeFileSync(
                script,
                `
                import { writeFileSync } from 'node:fs';
                const stream = process.${name};
                const events = [];
                stream.on('drain', () => {
                    events.push('drain');
                    stream.write('tail', () => events.push('tail'));
                });
                let callbacks = 0;
                const accepted = stream.write('a'.repeat(${size}), () => {
                    callbacks++;
                    events.push('first');
                });
                stream.write('b', () => {
                    callbacks++;
                    events.push('second');
                });
                process.${name === 'stdout' ? 'stderr' : 'stdout'}.write('ready');
                process.exitCode = 5;
                process.on('exit', () => {
                    writeFileSync(${JSON.stringify(report)}, JSON.stringify({
                        accepted,
                        callbacks,
                        events,
                        pending: stream.writableLength > 0,
                        needDrain: stream.writableNeedDrain,
                    }));
                });
                ${shutdown}
            `,
            );
            const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
            const closed = once(child, 'close');
            const chunks = [];
            const output = child[name];
            output.on('data', (chunk) => chunks.push(chunk));
            output.pause();
            // POSIX writers must return before the reader resumes. Forced exits leave
            // the pipe paused until child_process drains it after the child exits.
            const control = child[name === 'stdout' ? 'stderr' : 'stdout'];
            if (!forced) control.on('data', () => output.resume());
            else control.resume();

            // Windows pipe writes block, so the reader must resume without a handshake.
            const resume =
                process.platform === 'win32' ? setTimeout(() => output.resume(), 200) : undefined;
            try {
                equal((await closed)[0], 5);
                const result = JSON.parse(readFileSync(report, 'utf8'));
                const bytes = Buffer.concat(chunks);
                if (process.platform === 'win32') {
                    // Node writes Windows pipes synchronously, even on forced exit.
                    equal(bytes.toString(), 'a'.repeat(size) + 'b');
                    equal(result.accepted, true);
                    equal(result.callbacks, mode === 'explicit' ? 0 : 2);
                } else if (forced) {
                    assert(bytes.length > 0 && bytes.length < size);
                    assert(bytes.every((byte) => byte === 97));
                    equal(result.accepted, false);
                    equal(result.callbacks, 0);
                    equal(result.pending, true);
                    equal(result.needDrain, true);
                } else {
                    equal(bytes.toString(), 'a'.repeat(size) + 'btail');
                    equal(result.accepted, false);
                    equal(result.callbacks, 2);
                    equal(result.pending, false);
                    equal(result.needDrain, false);
                    // Node emits drain after the first callback instead if the pipe has no
                    // room for the second write when the first one completes.
                    const events = result.events.join(',');
                    assert(
                        events === 'drain,first,second,tail' ||
                            events === 'first,drain,second,tail',
                        events,
                    );
                }
            } finally {
                clearTimeout(resume);
                child.kill();
                rmSync(directory, { recursive: true, force: true });
            }
        });
    }
}

test('stdout and stderr complete concurrent writes awaited at module top level', () => {
    const result = spawnSync(
        process.execPath,
        [
            '-e',
            `
            await Promise.all([
                new Promise((resolve, reject) => {
                    process.stdout.write('x'.repeat(2 * 1024 * 1024), (error) => {
                        if (error) reject(error);
                        else resolve();
                    });
                }),
                new Promise((resolve, reject) => {
                    process.stderr.write('y'.repeat(2 * 1024 * 1024), (error) => {
                        if (error) reject(error);
                        else resolve();
                    });
                }),
            ]);
            process.stdout.write('done');
            process.stderr.write('done');
            process.exitCode = 6;
            `,
        ],
        { maxBuffer: 8 * 1024 * 1024 },
    );
    equal(result.status, 6);
    equal(result.stdout.toString(), 'x'.repeat(2 * 1024 * 1024) + 'done');
    equal(result.stderr.toString(), 'y'.repeat(2 * 1024 * 1024) + 'done');
});

test('setBlocking(true) on a piped stdout keeps large writes before an explicit exit', async () => {
    // The pipe holds less than this, so the write only completes if it blocks.
    const size = 512 * 1024;
    const child = spawn(
        process.execPath,
        [
            '-e',
            `
            process.stdout._handle.setBlocking(true);
            process.stdout.write('x'.repeat(${size}));
            process.exit(0);
            `,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let received = 0;
    child.stdout.on('data', (chunk) => (received += chunk.length));

    const [code] = await once(child, 'close');

    equal(code, 0);
    equal(received, size);
});
