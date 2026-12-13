import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execute } from '../runner/execute.mjs';
import { runPool } from '../runner/pool.mjs';
import { classifyProcess, controlledEnvironment, wptOutcome } from './execute.mjs';
import { manifestFiles, wptRelevance } from './inventory.mjs';
import { selectedForShard } from './main.mjs';
import { summarize, finishReport, mergeReports, exportSnapshot } from './report.mjs';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-compatibility-self-'));
const result = (id, status, extra = {}) => ({
    id,
    status,
    suite: 'node',
    file: id,
    group: 'streams',
    applicability: 'applicable',
    ...extra,
});
const report = (results, extra = {}) =>
    finishReport({
        schemaVersion: 1,
        metadata: {
            tuki: { commit: 'a'.repeat(40), version: '0.1.0' },
            build: { configuration: 'release' },
            platform: 'linux',
            architecture: 'x64',
        },
        inventory: { source: { suite: 'node', revision: 'b'.repeat(40) }, digest: 'inventory' },
        generatedAt: '2026-01-01T00:00:00.000Z',
        selection: { shard: '1/1' },
        wallTimeMs: 1,
        resources: { coordinatorPeakRssBytes: 1 },
        results,
        ...extra,
    });

try {
    const totals = summarize([
        result('pass', 'passed'),
        result('xfail', 'expected-failure'),
        result('xpass', 'unexpected-pass'),
        result('missing', 'unsupported', { attempted: true }),
        result('blocked', 'blocked'),
        result('pending', 'not-executed'),
        result('browser', 'not-applicable', { applicability: 'not-applicable' }),
    ]);
    assert.equal(totals.inventory, 7);
    assert.equal(totals.applicable, 6);
    assert.equal(totals.metrics.overallProgress.numerator, 2);
    assert.equal(totals.metrics.overallProgress.denominator, 6);
    assert(Math.abs(totals.metrics.overallProgress.percent - 100 / 3) < 1e-10);
    assert.equal(totals.executed, 4);
    assert.equal(totals.metrics.executedPassRate.percent, 50);
    assert.equal(summarize([]).metrics.overallProgress.percent, null);
    assert.equal(totals.subtests.completeInventory, false);
    assert.throws(() => summarize([result('invalid', 'ignored')]), /Invalid status/);

    const a = report([result('a', 'passed'), result('b', 'not-executed')]);
    const b = report([result('a', 'not-executed'), result('b', 'failed')]);
    assert.deepEqual(mergeReports([a, b]), mergeReports([b, a]));
    assert.equal(mergeReports([a, b]).completeness.execution, 'complete');
    assert.throws(
        () => mergeReports([a, report([result('a', 'failed'), result('b', 'failed')])]),
        /Overlapping/,
    );
    assert.throws(
        () => mergeReports([a, { ...b, metadata: { otherBuild: true } }]),
        /different builds/,
    );
    assert.throws(() => mergeReports([a, report([result('a', 'passed')])]), /Truncated/);

    const complete = await exportSnapshot(mergeReports([a, b]), temporary);
    const partial = await exportSnapshot(
        report(a.results, { generatedAt: '2026-01-02T00:00:00.000Z' }),
        temporary,
    );
    const catalog = JSON.parse(await fs.readFile(path.join(temporary, 'catalog.json'), 'utf8'));
    assert.equal(catalog.latest[complete.key], complete.snapshotId);
    assert.notEqual(complete.snapshotId, partial.snapshotId);
    assert.equal(catalog.reports.length, 2);
    assert.equal(
        'results' in JSON.parse(await fs.readFile(path.join(temporary, complete.summary), 'utf8')),
        false,
    );

    const manifest = {
        items: {
            testharness: {
                streams: {
                    'missing.any.js': [
                        'sha',
                        [null, {}],
                        ['/streams/missing.any.worker.html?x', {}],
                    ],
                },
            },
            reftest: { css: { 'render.html': ['sha', [null, {}, []]] } },
            support: { resources: { 'helper.js': ['sha', []] } },
        },
    };
    assert.equal(manifestFiles(manifest).length, 2);
    assert.equal(manifestFiles(manifest)[1].variants.length, 2);
    assert.equal(wptRelevance('streams/missing.any.js', 'testharness').applicability, 'applicable');
    assert.equal(wptRelevance('css/render.html', 'reftest').applicability, 'not-applicable');
    assert.equal(wptRelevance('future-standard/test.html', 'testharness').applicability, 'review');
    for (let index = 0; index < 100; index++) {
        assert.equal(
            [0, 1, 2].filter((shard) => selectedForShard(String(index), shard, 3)).length,
            1,
        );
    }

    const environment = controlledEnvironment(temporary);
    assert.equal(environment.GITHUB_TOKEN, undefined);
    assert.equal(environment.NODE_OPTIONS, undefined);
    assert.equal(environment.HOME, temporary);
    assert.equal(
        classifyProcess({ code: 1, stderr: 'Error: ERR_UNKNOWN_BUILTIN_MODULE: assert' }).status,
        'unsupported',
    );
    assert.equal(
        classifyProcess({ code: 1, stderr: 'AssertionError: API differs' }).status,
        'failed',
    );
    assert.equal(wptOutcome({ code: 0, stdout: '', stderr: '' }).status, 'blocked');

    const failure = await execute(process.execPath, [
        '-e',
        'throw new Error("expected assertion");',
    ]);
    assert.equal(classifyProcess(failure).status, 'failed');
    const timeout = await execute(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
        timeout: 100,
    });
    assert.equal(classifyProcess(timeout).status, 'timeout');
    const crash = await execute(process.execPath, ['-e', 'process.abort();'], {
        cwd: temporary,
        env: environment,
    });
    assert.equal(classifyProcess(crash).status, 'crash');
    const controller = new AbortController();
    const pending = execute(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
        signal: controller.signal,
    });
    controller.abort();
    assert.equal((await pending).failure, 'cancelled');

    let active = 0;
    let maximum = 0;
    await runPool([1, 2, 3, 4], 2, async () => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setImmediate(resolve));
        active--;
    });
    assert.equal(maximum, 2);
    console.log(
        'PASS compatibility inventory, scoring, merging, snapshots, isolation, failures, cancellation, and bounded execution',
    );
} finally {
    await fs.rm(temporary, { recursive: true, force: true });
}
