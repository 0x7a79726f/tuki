import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Worker, resourceLimits } from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';

function runWorker(source, options = {}) {
    const worker = new Worker(source, { eval: true, ...options });
    const message = once(worker, 'message');

    return { worker, message };
}

async function readAll(stream) {
    let text = '';

    for await (const chunk of stream) {
        text += chunk;
    }

    return text;
}

test('env defaults to a snapshot of the parent process.env', async () => {
    process.env.TUKI_WORKER_OPTIONS_TEST = 'snapshot';

    const { worker, message } = runWorker(
        "require('worker_threads').parentPort.postMessage(process.env.TUKI_WORKER_OPTIONS_TEST)",
    );
    delete process.env.TUKI_WORKER_OPTIONS_TEST;

    assert.deepEqual(await message, ['snapshot']);
    await once(worker, 'exit');
});

test('env replaces the worker environment and stringifies values', async () => {
    const { worker, message } = runWorker(
        "require('worker_threads').parentPort.postMessage({ ...process.env })",
        { env: { ONLY: 1 } },
    );

    assert.deepEqual(await message, [{ ONLY: '1' }]);
    await once(worker, 'exit');
});

test('execArgv sets process.execArgv inside the worker', async () => {
    const { worker, message } = runWorker(
        "require('worker_threads').parentPort.postMessage(process.execArgv)",
        { execArgv: ['--no-warnings'] },
    );

    assert.deepEqual(await message, [['--no-warnings']]);
    await once(worker, 'exit');
});

test('invalid env and execArgv options throw ERR_INVALID_ARG_TYPE', () => {
    assert.throws(() => new Worker('', { eval: true, env: 5 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    assert.throws(() => new Worker('', { eval: true, execArgv: '--no-warnings' }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('resourceLimits are reported to both threads and cleared on exit', async () => {
    assert.deepEqual(resourceLimits, {});

    const { worker, message } = runWorker(
        "const { parentPort, resourceLimits } = require('worker_threads');" +
            'parentPort.postMessage(resourceLimits.maxOldGenerationSizeMb)',
        { resourceLimits: { maxOldGenerationSizeMb: 64, codeRangeSizeMb: 'ignored' } },
    );

    assert.deepEqual(worker.resourceLimits, {
        maxYoungGenerationSizeMb: -1,
        maxOldGenerationSizeMb: 64,
        codeRangeSizeMb: -1,
        stackSizeMb: 4,
    });
    assert.deepEqual(await message, [64]);

    await once(worker, 'exit');
    assert.deepEqual(worker.resourceLimits, {});
});

test('stdout and stderr options expose worker output as readable streams', async () => {
    const worker = new Worker(
        "console.log('out'); process.stdout.write('raw\\n'); console.error('err');",
        { eval: true, stdout: true, stderr: true },
    );

    assert.equal(worker.stdin, null);

    const [stdout, stderr] = await Promise.all([readAll(worker.stdout), readAll(worker.stderr)]);

    assert.equal(stdout, 'out\nraw\n');
    assert.equal(stderr, 'err\n');
});

test('worker output goes to the parent process streams by default', () => {
    const fixture = fileURLToPath(new URL('./fixtures/stdio-forwarding.mjs', import.meta.url));

    const result = spawnSync(process.execPath, [fixture], { encoding: 'utf8' });

    assert.equal(result.status, 0);
    assert.equal(result.stdout, 'worker stdout\n');
    assert.equal(result.stderr, 'worker stderr\n');
});
