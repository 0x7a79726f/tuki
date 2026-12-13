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
