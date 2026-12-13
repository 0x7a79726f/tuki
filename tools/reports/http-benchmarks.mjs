// Export complete HTTP trial groups through the existing benchmark catalog.
const metrics = {
    successfulRps: ['Successful requests', 'req/s', 'higher'],
    meanMs: ['Mean latency', 'ms', 'lower'],
    p50Ms: ['p50 latency', 'ms', 'lower'],
    p90Ms: ['p90 latency', 'ms', 'lower'],
    p99Ms: ['p99 latency', 'ms', 'lower'],
    maxMs: ['Maximum latency', 'ms', 'lower'],
    transferMiBPerSecond: ['Transfer throughput', 'MiB/s', 'higher'],
    serverCpuPercent: ['Server CPU', '% of one CPU', 'neutral'],
    clientCpuPercent: ['Client CPU', '% of one CPU', 'neutral'],
    meanRssMiB: ['Mean server RSS', 'MiB', 'lower'],
    peakRssMiB: ['Peak server RSS', 'MiB', 'lower'],
};

function validateDistribution(value, repetitions) {
    if (
        value.count !== repetitions ||
        !['minimum', 'median', 'maximum', 'standardDeviation'].every(
            (key) =>
                typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0,
        ) ||
        value.minimum > value.median ||
        value.median > value.maximum
    ) {
        throw new Error('Invalid HTTP benchmark distribution');
    }
}

function metricValue(sample, metric) {
    const values = {
        successfulRps: sample.metrics.successfulRequests / sample.metrics.durationSeconds,
        meanMs: sample.metrics.latencyMs.mean,
        p50Ms: sample.metrics.latencyMs.p50,
        p90Ms: sample.metrics.latencyMs.p90,
        p99Ms: sample.metrics.latencyMs.p99,
        maxMs: sample.metrics.latencyMs.max,
        transferMiBPerSecond: sample.metrics.transferBytesPerSecond / 1024 ** 2,
        serverCpuPercent: sample.server.cpuPercent,
        clientCpuPercent: sample.client.cpuPercent,
        meanRssMiB: sample.server.meanRssBytes / 1024 ** 2,
        peakRssMiB: sample.server.peakRssBytes / 1024 ** 2,
    };
    return values[metric];
}

function verifyAggregate(samples, metric, recorded) {
    const values = samples.map((sample) => metricValue(sample, metric)).sort((a, b) => a - b);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const middle = Math.floor(values.length / 2);
    const calculated = {
        minimum: values[0],
        median: values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
        maximum: values.at(-1),
        standardDeviation: Math.sqrt(
            values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1),
        ),
    };
    for (const [name, value] of Object.entries(calculated)) {
        if (
            !Number.isFinite(value) ||
            Math.abs(value - recorded[name]) > Math.max(1, value) * 1e-9
        ) {
            throw new Error('HTTP summary does not match the raw trials');
        }
    }
}

export function httpBenchmarkDatasets(raw, options) {
    if (
        raw.schemaVersion !== 1 ||
        raw.kind !== 'http-server' ||
        !Array.isArray(raw.summary) ||
        !Array.isArray(raw.samples) ||
        !Number.isSafeInteger(raw.config?.repetitions) ||
        raw.config.repetitions < 3
    ) {
        throw new Error('Incomplete HTTP benchmark report');
    }
    const datasets = new Map();
    for (const row of raw.summary) {
        if (!['primary', 'fixed'].includes(row.phase)) continue;
        if (
            !['native', 'node-compat'].includes(row.workload) ||
            !['default', 'jitless'].includes(row.mode) ||
            !Number.isSafeInteger(row.connections) ||
            row.connections < 1 ||
            row.expectedRuns !== raw.config.repetitions
        ) {
            throw new Error('Invalid HTTP benchmark configuration');
        }
        const suffix = row.offeredRate === null ? 'wrk' : `oha-${row.offeredRate}`;
        const id = `${options.id}-${row.workload}-${row.mode}-${suffix}`;
        if (!datasets.has(id)) {
            const workload =
                row.workload === 'native' ? 'Native HTTP APIs' : 'Node HTTP compatibility';
            const method =
                row.phase === 'primary'
                    ? 'wrk closed-loop throughput'
                    : `oha ${row.offeredRate.toLocaleString('en-US')} req/s, corrected latency`;
            datasets.set(id, {
                id,
                kind: 'http',
                title: `${raw.metadata.baselineProtocolSatisfied ? '' : 'Short screening: '}${workload}, ${row.mode}, ${method}`,
                historical: options.historical ?? false,
                source: options.source,
                platform: [
                    raw.metadata.serverMachine.system,
                    raw.metadata.serverMachine.architecture,
                    `${raw.metadata.serverMachine.logicalCores} logical CPUs`,
                ].join(', '),
                rounds: raw.config.repetitions,
                recordedAt: raw.metadata.startedAt,
                tukiCommit: raw.metadata.tukiCommit,
                libjsRevision: raw.metadata.libjsRevision,
                binaries: {},
                operations: [],
                limitations: [
                    ...raw.metadata.limitations,
                    `Load generator: ${raw.metadata.client[row.generator].version}.`,
                    `Client placement: ${raw.metadata.client.placement}.`,
                    'A client-limited result does not establish maximum server throughput.',
                    `Runtime source patch SHA-256: ${raw.metadata.runtimePatchSha256}.`,
                ],
            });
        }
        const dataset = datasets.get(id);
        const binary = raw.metadata.runtimes[row.runtime];
        if (!binary || !/^[a-f0-9]{64}$/.test(binary.sha256)) {
            throw new Error('Missing HTTP runtime identity');
        }
        dataset.binaries[row.runtime] = {
            bytes: binary.bytes,
            sha256: binary.sha256,
            version: binary.version.split('\n')[0],
        };
        for (const [metric, [label, unit, direction]] of Object.entries(metrics)) {
            const operationId = `${metric}-c${row.connections}`;
            let operation = dataset.operations.find((value) => value.id === operationId);
            if (!operation) {
                operation = {
                    id: operationId,
                    label: `${label}, ${row.connections} connections`,
                    metric,
                    metricLabel: label,
                    connections: row.connections,
                    direction,
                    unit,
                    description:
                        `${raw.config.repetitions} independent measured trials per runtime. ` +
                        'Latency values summarize per-run distributions; they are not pooled percentiles.',
                    values: [],
                    failures: [],
                };
                dataset.operations.push(operation);
            }
            if (row.status !== 'pass' || row.failedRuns || row.attemptedRuns !== row.expectedRuns) {
                operation.failures.push({
                    runtime: row.runtime,
                    attempted: row.attemptedRuns,
                    expected: row.expectedRuns,
                    failed: row.failedRuns,
                    reasons: row.failures,
                });
                continue;
            }
            const samples = raw.samples.filter(
                (sample) =>
                    sample.phase === row.phase &&
                    sample.workload === row.workload &&
                    sample.mode === row.mode &&
                    sample.runtime === row.runtime &&
                    sample.generator === row.generator &&
                    sample.connections === row.connections &&
                    sample.threads === row.threads &&
                    sample.offeredRate === row.offeredRate,
            );
            if (
                samples.length !== raw.config.repetitions ||
                new Set(samples.map((sample) => sample.repetition)).size !== samples.length ||
                samples.some(
                    (sample) =>
                        sample.status !== 'pass' ||
                        sample.cleanupVerified !== true ||
                        Object.values(sample.metrics.errors).some((count) => count !== 0),
                )
            ) {
                throw new Error('HTTP summary includes failed, duplicated or incomplete trials');
            }
            const distribution = row.statistics?.[metric];
            if (!distribution) throw new Error(`Missing HTTP metric: ${metric}`);
            validateDistribution(distribution, raw.config.repetitions);
            verifyAggregate(samples, metric, distribution);
            operation.values.push({
                runtime: row.runtime,
                ...distribution,
                clientLimited: row.clientLimited,
            });
        }
    }
    return [...datasets.values()].map((dataset) => ({
        ...dataset,
        operations: dataset.operations.sort(
            (left, right) =>
                left.connections - right.connections || left.metric.localeCompare(right.metric),
        ),
    }));
}
