import { useState } from 'react';
import type { BenchmarkDataset, BenchmarkOperation } from '@/lib/benchmarks';

export function HttpBenchmarkChart({
    dataset,
    operation,
}: {
    dataset: BenchmarkDataset;
    operation: BenchmarkOperation;
}) {
    const [detail, setDetail] = useState('');
    const workloads = dataset.operations.filter((entry) => entry.metric === operation.metric);
    const connections = workloads.map((entry) => entry.connections ?? 1);
    const maximumConnections = Math.max(2, ...connections);
    const maximum = Math.max(
        1,
        ...workloads.flatMap((entry) => entry.values.map((value) => value.maximum)),
    );
    const runtimes = Object.keys(dataset.binaries);
    const x = (value: number) => 100 + (Math.log2(value) / Math.log2(maximumConnections)) * 650;
    const y = (value: number) => 300 - (value / maximum) * 240;
    const format = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
    const patterns = ['none', '8 4', '3 3', '8 3 2 3'];

    return (
        <figure className="compatibility-chart">
            <figcaption>
                {operation.metricLabel}, median {operation.unit} by concurrent connections.
                {operation.direction === 'higher' && ' Higher is better for this workload.'}
                {operation.direction === 'lower' && ' Lower is better at this offered load.'}{' '}
                Client-limited results do not establish maximum server throughput.
            </figcaption>
            <svg
                viewBox="0 0 800 355"
                role="group"
                aria-label={`${operation.metricLabel} in ${operation.unit}, by connections`}
            >
                <line x1={100} y1={60} x2={100} y2={300} stroke="currentColor" />
                <line x1={100} y1={300} x2={750} y2={300} stroke="currentColor" />
                {[0, 1, 2, 3, 4].map((tick) => (
                    <text key={tick} x={90} y={y((maximum * tick) / 4) + 4} textAnchor="end">
                        {format((maximum * tick) / 4)}
                    </text>
                ))}
                {connections.map((count) => (
                    <text key={count} x={x(count)} y={320} textAnchor="middle">
                        {count}
                    </text>
                ))}
                <text x={395} y={347} textAnchor="middle">
                    Concurrent persistent connections (log₂ scale)
                </text>
                {runtimes.map((runtime, index) => {
                    const points = workloads.flatMap((entry) => {
                        const value = entry.values.find(
                            (candidate) => candidate.runtime === runtime,
                        );
                        return value ? [{ value, connections: entry.connections ?? 1 }] : [];
                    });
                    return (
                        <g key={runtime} data-runtime={runtime}>
                            <line
                                x1={70 + index * 170}
                                x2={100 + index * 170}
                                y1={25}
                                y2={25}
                                stroke="currentColor"
                                strokeDasharray={patterns[index % patterns.length]}
                            />
                            <text x={106 + index * 170} y={29}>
                                {runtime}
                            </text>
                            <polyline
                                points={points
                                    .map(
                                        (point) =>
                                            `${x(point.connections)},${y(point.value.median)}`,
                                    )
                                    .join(' ')}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={2}
                                strokeDasharray={patterns[index % patterns.length]}
                            />
                            {points.map((point) => {
                                const { median, minimum, maximum, clientLimited } = point.value;
                                const range = `${format(minimum)} to ${format(maximum)}`;
                                const label = [
                                    runtime,
                                    `${point.connections} connections`,
                                    `${format(median)} ${operation.unit} (range ${range})`,
                                    clientLimited && 'Client-limited',
                                ]
                                    .filter(Boolean)
                                    .join(' · ');

                                return (
                                    <g key={point.connections}>
                                        <line
                                            x1={x(point.connections)}
                                            x2={x(point.connections)}
                                            y1={y(point.value.minimum)}
                                            y2={y(point.value.maximum)}
                                            stroke="currentColor"
                                            opacity={0.35}
                                        />
                                        <circle
                                            cx={x(point.connections)}
                                            cy={y(point.value.median)}
                                            r={5}
                                            fill="currentColor"
                                            role="img"
                                            tabIndex={0}
                                            aria-label={label}
                                            onFocus={() => setDetail(label)}
                                            onBlur={() => setDetail('')}
                                            onPointerEnter={() => setDetail(label)}
                                            onPointerLeave={() => setDetail('')}
                                        />
                                    </g>
                                );
                            })}
                        </g>
                    );
                })}
            </svg>
            <p className="chart-detail">
                {detail || 'Hover over a point or focus it to see the measured range.'}
            </p>
        </figure>
    );
}
