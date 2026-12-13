import fs from 'node:fs/promises';
import { httpBenchmarkDatasets } from './http-benchmarks.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '../../tests/compatibility/inventory.mjs';
import { writeJson } from '../../tests/compatibility/report.mjs';

function finiteNumber(value, name, minimum = 0) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
        throw new Error(`Invalid benchmark ${name}`);
    }
    return value;
}

export function distribution(samples) {
    if (!samples.length) throw new Error('Benchmark has no samples');
    const sorted = samples.map((value) => finiteNumber(value, 'sample')).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    return { minimum: sorted[0], median, maximum: sorted.at(-1), count: sorted.length };
}

export function benchmarkDataset(raw, { id, title, source, historical }) {
    if (!Number.isSafeInteger(raw.rounds) || raw.rounds < 1 || !raw.samples?.length) {
        throw new Error('Incomplete URL benchmark report');
    }
    const metrics = new Map();
    const signatures = new Map();
    const seen = new Set();
    const runtimes = new Set();
    const rounds = new Map();

    for (const sample of raw.samples) {
        if (!Number.isSafeInteger(sample.round) || sample.round < 0 || sample.round >= raw.rounds) {
            throw new Error('Invalid benchmark round');
        }
        const roundKey = `${sample.runtime}/${sample.round}`;
        if (rounds.has(roundKey)) throw new Error('Duplicate runtime round');
        if (!sample.timings?.length) throw new Error('Missing operation timings');
        rounds.set(roundKey, sample.timings.length);
        runtimes.add(sample.runtime);
        for (const timing of sample.timings) {
            if (typeof timing.name !== 'string' || !timing.name)
                throw new Error('Missing workload name');
            finiteNumber(timing.iterations, 'iterations', 1);
            if (!Number.isSafeInteger(timing.iterations))
                throw new Error('Invalid iteration count');
            finiteNumber(timing.nanoseconds, 'nanoseconds');
            finiteNumber(timing.checksum, 'checksum');
            const signature = JSON.stringify([timing.iterations, timing.checksum]);
            if (signatures.has(timing.name) && signatures.get(timing.name) !== signature) {
                throw new Error(`Incomparable benchmark output: ${timing.name}`);
            }
            signatures.set(timing.name, signature);
            const unique = `${roundKey}/${timing.name}`;
            if (seen.has(unique)) throw new Error('Duplicate operation sample');
            seen.add(unique);
            if (!metrics.has(timing.name)) metrics.set(timing.name, new Map());
            const series = metrics.get(timing.name);
            if (!series.has(sample.runtime)) series.set(sample.runtime, []);
            series.get(sample.runtime).push(timing.nanoseconds / timing.iterations);
        }
    }
    const runtimeNames = [...runtimes].sort();
    const operations = [...metrics]
        .sort(([left], [right]) => left.localeCompare(right, 'en'))
        .map(([name, series]) => {
            const values = runtimeNames.map((runtime) => {
                const samples = series.get(runtime);
                if (samples?.length !== raw.rounds)
                    throw new Error(`Incomplete workload: ${name}/${runtime}`);
                return { runtime, ...distribution(samples) };
            });
            const [iterations, checksum] = JSON.parse(signatures.get(name));
            return { id: name, label: name, unit: 'ns/op', iterations, checksum, values };
        });
    const startup = new Map();
    const startupKeys = new Set();
    for (const sample of raw.startup ?? []) {
        const key = `${sample.runtime}/${sample.round}/${sample.repetition}`;
        if (startupKeys.has(key)) throw new Error('Duplicate startup sample');
        startupKeys.add(key);
        if (!startup.has(sample.runtime)) startup.set(sample.runtime, []);
        startup
            .get(sample.runtime)
            .push(finiteNumber(sample.nanoseconds, 'startup nanoseconds') / 1e6);
    }
    if (startup.size) {
        operations.push({
            id: 'process-startup',
            label: 'Empty JavaScript module startup',
            unit: 'ms/process',
            iterations: 1,
            values: [...startup]
                .sort(([a], [b]) => a.localeCompare(b, 'en'))
                .map(([runtime, samples]) => ({
                    runtime,
                    ...distribution(samples),
                })),
        });
    }
    const binaries = {};
    for (const runtime of new Set([...runtimeNames, ...startup.keys()])) {
        const binary = raw.binaries?.[runtime];
        if (
            !/^[a-f0-9]{64}$/.test(binary?.sha256 ?? '') ||
            (runtimeNames.includes(runtime) && typeof raw.versions?.[runtime] !== 'string')
        ) {
            throw new Error(`Missing executable identity: ${runtime}`);
        }
        binaries[runtime] = {
            bytes: finiteNumber(binary.bytes, 'binary bytes', 1),
            sha256: binary.sha256,
            version: raw.versions?.[runtime]?.split('\n')[0] ?? null,
        };
    }
    const measurement = raw.measurement;
    return {
        id,
        title,
        historical,
        source,
        platform: raw.machine,
        rounds: raw.rounds,
        binaries,
        recordedAt: measurement?.generatedAt ?? null,
        tukiCommit: measurement?.tuki?.commit ?? null,
        libjsRevision: measurement?.libjsRevision ?? null,
        operations,
        limitations: [
            'Local release microbenchmarks; these workloads do not establish general runtime performance.',
            'Operation timings exclude process startup. Startup is a separate metric.',
            'Executable sizes describe different feature sets and are not equivalent-feature comparisons.',
            ...(historical
                ? [
                      'Historical runtime commit and measurement date are unavailable when not recorded by the original report.',
                  ]
                : []),
        ],
    };
}

export async function exportBenchmarks(inputs, output) {
    const datasets = [];
    for (const entry of inputs) {
        const contents = await fs.readFile(entry.file);
        const raw = JSON.parse(contents);
        const options = {
            ...entry,
            source: { file: entry.sourceFile, sha256: hash(contents) },
        };
        if (raw.kind === 'http-server') datasets.push(...httpBenchmarkDatasets(raw, options));
        else datasets.push(benchmarkDataset(raw, options));
    }
    await writeJson(output, { schemaVersion: 1, datasets });
    return datasets;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [manifest, output] = process.argv.slice(2);
    if (!manifest || !output) throw new Error('Usage: benchmarks.mjs MANIFEST OUTPUT');
    const entries = JSON.parse(await fs.readFile(manifest, 'utf8'));
    await exportBenchmarks(entries, output);
}
