import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, assertStrictEquals } from '../harness/assert.mjs';
import { execute, parseProtocol, processFailure } from './execute.mjs';
import { root } from './runtimes.mjs';
import { applyExpectation } from './expectations.mjs';
import { testCancellation } from './cancellation-self-test.mjs';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-runner-self-'));
const runner = path.join(root, 'tests/runner/main.mjs');
const fixtures = path.join(root, 'tests/runner/fixtures');
const cases = JSON.parse(await fs.readFile(path.join(fixtures, 'cases.json'), 'utf8'));
const expectedFailures = {
    assertion: 'test-failure',
    'async-assertion': 'test-failure',
    timeout: 'timeout',
    'early-exit': 'Missing test completion record',
    'malformed-record': 'Malformed test record',
    'duplicate-record': 'Invalid test completion counts',
};

const upstreamResult = {
    status: 'fail',
    failure: 'exit: expected 0, received 1',
};
const upstreamSnapshot = {
    failure: upstreamResult.failure,
    output: { code: 1, signal: null, stdout: 'assertion 1\n', stderr: 'known error\n' },
};
const upstreamExpectation = {
    reason: 'Pinned engine regression fixture',
    snapshot: upstreamSnapshot,
};

assertStrictEquals(
    applyExpectation(upstreamResult, upstreamSnapshot, upstreamExpectation).status,
    'xfail',
);
for (const output of [
    { ...upstreamSnapshot.output, code: 101 },
    { ...upstreamSnapshot.output, signal: 'SIGABRT' },
    { ...upstreamSnapshot.output, stdout: '' },
    { ...upstreamSnapshot.output, stderr: 'different error\n' },
    { ...upstreamSnapshot.output, failure: 'timeout' },
]) {
    assertStrictEquals(
        applyExpectation(upstreamResult, { ...upstreamSnapshot, output }, upstreamExpectation)
            .status,
        'fail',
    );
}
assertStrictEquals(
    applyExpectation({ status: 'pass', failure: null }, {}, upstreamExpectation).status,
    'xpass',
);

try {
    await testCancellation();
    for (const { name, status } of cases) {
        const file = path.join(fixtures, `${name}.test.mjs`);
        const report = path.join(temporary, `${name}.json`);
        const output = await execute(
            process.execPath,
            // Windows process startup can exceed 500 ms, especially with antivirus scanning.
            [
                runner,
                '--runtime',
                'node',
                '--timeout',
                process.platform === 'win32' ? '2000' : '500',
                '--report',
                report,
                file,
            ],
            { timeout: process.platform === 'win32' ? 10000 : 5000 },
        );

        assertStrictEquals(output.code, status, `${name}: ${output.stdout}\n${output.stderr}`);

        if (name === 'all-cleanups' || name === 'xfail-setup') {
            assert((output.stdout + output.stderr).includes('cleanup-ran'));
        }

        if (expectedFailures[name]) {
            const result = JSON.parse(await fs.readFile(report, 'utf8'));

            assertStrictEquals(result.results[0].failure, expectedFailures[name], name);
        }

        console.log(`PASS runner/${name}`);
    }

    const output = await execute(process.execPath, [path.join(fixtures, 'flood.mjs')], {
        maxOutput: 8192,
    });

    assertStrictEquals(output.failure, 'output-limit');
    assert(output.stdout.length + output.stderr.length <= 8192);

    const signal = await execute(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"]);

    assert(signal.signal || signal.code !== 0);
    assertStrictEquals(processFailure({ code: 101, stderr: 'thread panicked' }), 'rust-panic');
    assertStrictEquals(
        processFailure({ code: 1, stderr: 'Unhandled promise rejection' }),
        'unhandled-rejection',
    );
    assertStrictEquals(
        processFailure({ code: 1, stderr: 'TypeError: marker' }),
        'uncaught-exception',
    );
    assertStrictEquals(processFailure({ code: 3, stderr: '' }), 'exit: 3');

    for (const source of ['', '@@TUKI_TEST@@{}\n', '@@TUKI_TEST@@{invalid}\n']) {
        let rejected = false;

        try {
            parseProtocol({ stdout: source });
        } catch {
            rejected = true;
        }

        assert(rejected, 'Invalid protocol accepted');
    }

    const filtered = await execute(process.execPath, [
        runner,
        '--runtime',
        'node',
        '--test-name',
        'does not exist',
    ]);

    assertStrictEquals(filtered.code, 2, 'A name filter must not silently run zero tests');

    const fromOtherDirectory = await execute(
        process.execPath,
        [runner, '--runtime', 'node', '--filter', 'harness/assertions'],
        { cwd: temporary },
    );

    assertStrictEquals(fromOtherDirectory.code, 0, fromOtherDirectory.stderr);
    console.log(
        `PASS runner/output-limit, signal, protocol, cwd, filtering (${cases.length + 5} groups)`,
    );
} finally {
    await fs.rm(temporary, { recursive: true, force: true });
}
