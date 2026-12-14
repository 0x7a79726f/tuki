import assert from 'node:assert/strict';
import { benchmarkDataset, distribution } from './benchmarks.mjs';

const raw = {
    machine: 'test-platform',
    rounds: 2,
    versions: { tuki: 'tuki 0.1.0', node: 'v24.22.1' },
    binaries: {
        tuki: { bytes: 10, sha256: 'a'.repeat(64), path: '/private/must-not-be-public' },
        node: { bytes: 20, sha256: 'b'.repeat(64) },
    },
    samples: ['tuki', 'node'].flatMap((runtime) =>
        [0, 1].map((round) => ({
            runtime,
            round,
            timings: [
                { name: 'construct', iterations: 10, nanoseconds: round ? 300 : 100, checksum: 5 },
            ],
        })),
    ),
    startup: ['tuki', 'node'].flatMap((runtime) =>
        [0, 1].map((round) => ({
            runtime,
            round,
            repetition: 0,
            nanoseconds: (round + 1) * 1000000,
        })),
    ),
};
const options = {
    id: 'fixture',
    title: 'Fixture',
    source: { file: 'fixture.json' },
    historical: true,
};
const summary = benchmarkDataset(raw, options);
assert.deepEqual(distribution([30, 10]), { minimum: 10, median: 20, maximum: 30, count: 2 });
assert.equal(summary.operations[0].unit, 'ns/op');
assert.equal(summary.operations[0].values[0].median, 20);
assert.equal(summary.operations[1].unit, 'ms/process');
assert.equal(summary.operations[1].values[0].median, 1.5);
assert.equal(summary.recordedAt, null);
assert.equal(summary.tukiCommit, null);
assert.equal(summary.binaries.tuki.path, undefined);
assert(!JSON.stringify(summary).includes('/private/'));

const mismatched = structuredClone(raw);
mismatched.samples[1].timings[0].checksum = 6;
assert.throws(() => benchmarkDataset(mismatched, options), /Incomparable benchmark output/);
const incomplete = structuredClone(raw);
incomplete.samples.pop();
assert.throws(() => benchmarkDataset(incomplete, options), /Incomplete workload/);
const duplicate = structuredClone(raw);
duplicate.samples.push(duplicate.samples[0]);
assert.throws(() => benchmarkDataset(duplicate, options), /Duplicate runtime round/);
assert.throws(() => distribution([NaN]), /Invalid benchmark sample/);
assert.throws(() => distribution([]), /no samples/);

const historical = structuredClone(raw);
historical.binaries.baseline = { bytes: 30, sha256: 'c'.repeat(64) };
historical.startup.push({ runtime: 'baseline', round: 0, repetition: 0, nanoseconds: 1000000 });
assert.equal(benchmarkDataset(historical, options).binaries.baseline.version, null);
console.log(
    'PASS benchmark units, medians, sample completeness, output equivalence, and public provenance',
);

const { httpBenchmarkDatasets } = await import('./http-benchmarks.mjs');
const httpMetrics = [
    'successfulRps',
    'meanMs',
    'p50Ms',
    'p90Ms',
    'p99Ms',
    'maxMs',
    'transferMiBPerSecond',
    'serverCpuPercent',
    'clientCpuPercent',
    'meanRssMiB',
    'peakRssMiB',
];
const constant = { minimum: 1, median: 1, maximum: 1, standardDeviation: 0, count: 3 };
const httpRaw = {
    schemaVersion: 1,
    kind: 'http-server',
    config: { repetitions: 3 },
    metadata: {
        serverMachine: { system: 'fixture', architecture: 'fixture', logicalCores: 4 },
        startedAt: '2026-12-14T00:00:00Z',
        tukiCommit: 'a'.repeat(40),
        libjsRevision: 'b'.repeat(40),
        runtimePatchSha256: 'c'.repeat(64),
        baselineProtocolSatisfied: false,
        limitations: [],
        client: { wrk: { version: 'wrk fixture' }, placement: 'same host' },
        runtimes: {
            fixture: {
                bytes: 10,
                sha256: 'd'.repeat(64),
                version: 'fixture 1.0',
                executable: '/private/runtime',
            },
        },
    },
    summary: [
        {
            runtime: 'fixture',
            workload: 'native',
            mode: 'default',
            phase: 'primary',
            generator: 'wrk',
            connections: 10,
            threads: 2,
            offeredRate: null,
            expectedRuns: 3,
            attemptedRuns: 3,
            failedRuns: 0,
            status: 'pass',
            clientLimited: true,
            statistics: Object.fromEntries(httpMetrics.map((metric) => [metric, { ...constant }])),
        },
    ],
    samples: [0, 1, 2].map((repetition) => ({
        runtime: 'fixture',
        workload: 'native',
        mode: 'default',
        phase: 'primary',
        generator: 'wrk',
        connections: 10,
        threads: 2,
        offeredRate: null,
        repetition,
        status: 'pass',
        cleanupVerified: true,
        metrics: {
            successfulRequests: 2,
            durationSeconds: 2,
            transferBytesPerSecond: 1024 ** 2,
            latencyMs: { mean: 1, p50: 1, p90: 1, p99: 1, max: 1 },
            errors: { timeout: 0 },
        },
        server: { cpuPercent: 1, meanRssBytes: 1024 ** 2, peakRssBytes: 1024 ** 2 },
        client: { cpuPercent: 1 },
    })),
};
const http = httpBenchmarkDatasets(httpRaw, options)[0];
assert.equal(http.kind, 'http');
assert.match(http.title, /Short screening/);
assert.equal(http.operations.find((value) => value.metric === 'successfulRps').direction, 'higher');
assert.equal(http.operations[0].values[0].clientLimited, true);
assert(!JSON.stringify(http).includes('/private/'));
const failedHttp = structuredClone(httpRaw);
failedHttp.summary[0].status = 'incomplete-or-failed';
failedHttp.summary[0].failedRuns = 1;
failedHttp.summary[0].failures = ['timeout'];
failedHttp.summary[0].statistics = null;
assert.equal(httpBenchmarkDatasets(failedHttp, options)[0].operations[0].values.length, 0);
assert.equal(httpBenchmarkDatasets(failedHttp, options)[0].operations[0].failures[0].failed, 1);
const tamperedHttp = structuredClone(httpRaw);
tamperedHttp.samples[0].metrics.errors.timeout = 1;
assert.throws(
    () => httpBenchmarkDatasets(tamperedHttp, options),
    /failed, duplicated or incomplete/,
);
const wrongAggregate = structuredClone(httpRaw);
wrongAggregate.summary[0].statistics.successfulRps = {
    minimum: 2,
    median: 2,
    maximum: 2,
    standardDeviation: 0,
    count: 3,
};
assert.throws(() => httpBenchmarkDatasets(wrongAggregate, options), /does not match/);
console.log('PASS HTTP units, raw trial accounting, screening labels, failures and provenance');

const { currentBenchmarkCatalog } = await import('./current-benchmarks.mjs');
const current = {
    ...summary,
    historical: false,
    recordedAt: '2026-12-14T00:00:00Z',
    tukiCommit: 'a'.repeat(40),
    binaries: {
        ...summary.binaries,
        'tuki-old': summary.binaries.tuki,
        quickjs: summary.binaries.tuki,
    },
    operations: summary.operations.map((operation) => ({
        ...operation,
        values: [
            ...operation.values,
            { ...operation.values[0], runtime: 'tuki-old' },
            { ...operation.values[0], runtime: 'quickjs' },
        ],
    })),
};
const published = currentBenchmarkCatalog({ schemaVersion: 1, datasets: [summary, current] });
assert.equal(published.datasets.length, 1);
assert.deepEqual(Object.keys(published.datasets[0].binaries).sort(), ['node', 'tuki']);
assert(published.datasets[0].operations.every((operation) => operation.values.length === 2));
console.log('PASS current benchmark catalog excludes historical data and obsolete runtimes');
