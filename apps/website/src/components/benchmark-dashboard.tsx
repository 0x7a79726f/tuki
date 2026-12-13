'use client';

import { useEffect, useState } from 'react';
import type { BenchmarkCatalog } from '@/lib/benchmarks';

export function BenchmarkDashboard() {
    const [catalog, setCatalog] = useState<BenchmarkCatalog>();
    const [datasetId, setDatasetId] = useState('');
    const [operationId, setOperationId] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            const response = await fetch('/benchmark-data/catalog.json', {
                signal: controller.signal,
            });
            if (!response.ok)
                throw new Error(`Benchmark data could not be loaded (${response.status})`);
            const value: BenchmarkCatalog = await response.json();
            if (value.schemaVersion !== 1 || !Array.isArray(value.datasets)) {
                throw new Error('Unsupported benchmark catalog');
            }
            if (!controller.signal.aborted) setCatalog(value);
        }
        load().catch((failure: Error) => {
            if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
    }, []);

    if (error) return <p role="alert">{error}</p>;
    if (!catalog) return <p role="status">Loading measured benchmark data...</p>;
    if (!catalog.datasets.length) return <p>No benchmark dataset is available.</p>;
    const dataset = catalog.datasets.find((entry) => entry.id === datasetId) ?? catalog.datasets[0];
    const operation =
        dataset.operations.find((entry) => entry.id === operationId) ?? dataset.operations[0];
    const maximum = Math.max(1, ...operation.values.map((value) => value.maximum));
    const format = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

    return (
        <section aria-label="Measured benchmarks">
            <div className="compatibility-controls">
                <label>
                    Dataset
                    <select
                        value={dataset.id}
                        onChange={(event) => setDatasetId(event.target.value)}
                    >
                        {catalog.datasets.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                                {entry.title}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    Workload
                    <select
                        value={operation.id}
                        onChange={(event) => setOperationId(event.target.value)}
                    >
                        {dataset.operations.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                                {entry.label}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            <p>
                {dataset.historical
                    ? 'Historical release measurements.'
                    : 'Measured release binary.'}{' '}
                {dataset.platform}. {dataset.rounds} workload rounds.{' '}
                {dataset.recordedAt
                    ? `Recorded ${dataset.recordedAt}.`
                    : 'The original report does not record a measurement timestamp.'}
            </p>
            {dataset.tukiCommit && (
                <p>
                    Tested Tuki commit:{' '}
                    <a href={`https://github.com/tukijs/tuki/commit/${dataset.tukiCommit}`}>
                        {dataset.tukiCommit.slice(0, 12)}
                    </a>
                    . LibJS revision: {dataset.libjsRevision?.slice(0, 12)}.
                </p>
            )}
            <figure className="compatibility-chart">
                <figcaption>
                    {operation.label}, median {operation.unit}. Lower is better for this workload.
                </figcaption>
                <svg
                    viewBox={`0 0 800 ${operation.values.length * 50 + 20}`}
                    role="img"
                    aria-label={`${operation.label} medians in ${operation.unit}`}
                >
                    {operation.values.map((value, index) => (
                        <g key={value.runtime}>
                            <text x={0} y={index * 50 + 26}>
                                {value.runtime}
                            </text>
                            <rect
                                x={155}
                                y={index * 50 + 10}
                                width={(value.median / maximum) * 450}
                                height={22}
                                fill="currentColor"
                                opacity={0.65}
                            />
                            <text x={620} y={index * 50 + 26}>
                                {format(value.median)} {operation.unit}
                            </text>
                        </g>
                    ))}
                </svg>
            </figure>
            <div className="compatibility-table">
                <table>
                    <thead>
                        <tr>
                            <th>Runtime</th>
                            <th>Median ({operation.unit})</th>
                            <th>Minimum</th>
                            <th>Maximum</th>
                            <th>Samples</th>
                        </tr>
                    </thead>
                    <tbody>
                        {operation.values.map((value) => (
                            <tr key={value.runtime}>
                                <th>{value.runtime}</th>
                                <td>{format(value.median)}</td>
                                <td>{format(value.minimum)}</td>
                                <td>{format(value.maximum)}</td>
                                <td>{value.count}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p>
                {operation.iterations.toLocaleString('en-US')} iterations per sample.
                {operation.checksum === undefined
                    ? ''
                    : ` Every runtime produced checksum ${operation.checksum.toLocaleString('en-US')}.`}{' '}
                Operation samples and process startup samples have separate units.
            </p>
            <details>
                <summary>Executable identities and measurement limits</summary>
                <ul>
                    {Object.entries(dataset.binaries).map(([runtime, binary]) => (
                        <li key={runtime}>
                            {runtime}: {binary.version ?? 'version not recorded'},{' '}
                            {binary.bytes.toLocaleString('en-US')} bytes.
                            <p className="compatibility-provenance">SHA-256: {binary.sha256}</p>
                        </li>
                    ))}
                </ul>
                <ul>
                    {dataset.limitations.map((limitation) => (
                        <li key={limitation}>{limitation}</li>
                    ))}
                </ul>
                <p className="compatibility-provenance">
                    Source report: {dataset.source.file}. SHA-256: {dataset.source.sha256}.
                </p>
            </details>
        </section>
    );
}
