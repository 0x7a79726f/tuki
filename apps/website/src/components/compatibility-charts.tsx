import { outcomeLabels, type Snapshot, type Totals } from '@/lib/compatibility';

export function OutcomeDistribution({ totals }: { totals: Totals }) {
    const entries = Object.entries(totals.counts).filter(([, count]) => count > 0);
    let offset = 0;

    return (
        <figure className="compatibility-chart">
            <figcaption>Upstream file outcomes</figcaption>
            <svg viewBox="0 0 800 28" role="img" aria-label="File outcome distribution">
                {entries.map(([status, count]) => {
                    const width = totals.inventory ? (count / totals.inventory) * 800 : 0;
                    const x = offset;
                    offset += width;
                    return (
                        <rect
                            key={status}
                            x={x}
                            y={0}
                            width={width}
                            height={28}
                            className={`outcome-${status}`}
                        >
                            <title>
                                {status}: {count} files
                            </title>
                        </rect>
                    );
                })}
            </svg>
            <ul className="outcome-legend">
                {entries.map(([status, count]) => (
                    <li key={status}>
                        <span className={`outcome-swatch outcome-${status}`} />
                        {outcomeLabels[status as keyof typeof outcomeLabels]}:{' '}
                        {count.toLocaleString('en-US')}
                    </li>
                ))}
            </ul>
        </figure>
    );
}

export function HistoryCharts({ history }: { history: Snapshot[] }) {
    const points = [...history].sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
    if (points.length < 2)
        return <p>Progress graphs appear after a second snapshot for this platform and build.</p>;
    const maxPassed = Math.max(
        1,
        ...points.map((point) => point.totals.metrics.overallProgress.numerator),
    );

    return (
        <section aria-label="Historical compatibility">
            {[
                { label: 'Passing files over time', maximum: maxPassed, percent: false },
                { label: 'Progress across the applicable inventory', maximum: 100, percent: true },
            ].map((chart) => (
                <figure className="compatibility-chart" key={chart.label}>
                    <figcaption>{chart.label}</figcaption>
                    <svg viewBox="0 0 800 200" role="img" aria-label={chart.label}>
                        <text x={0} y={15}>
                            {chart.maximum}
                            {chart.percent ? '%' : ''}
                        </text>
                        <text x={0} y={174}>
                            0
                        </text>
                        <path
                            d="M 70 10 V 170 H 790"
                            fill="none"
                            stroke="currentColor"
                            opacity={0.35}
                        />
                        <polyline
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                            points={points
                                .map((point, index) => {
                                    const value = chart.percent
                                        ? (point.totals.metrics.overallProgress.percent ?? 0)
                                        : point.totals.metrics.overallProgress.numerator;
                                    return `${70 + (index / (points.length - 1)) * 710},${170 - (value / chart.maximum) * 150}`;
                                })
                                .join(' ')}
                        />
                        {points.map((point, index) => {
                            const value = chart.percent
                                ? (point.totals.metrics.overallProgress.percent ?? 0)
                                : point.totals.metrics.overallProgress.numerator;
                            return (
                                <circle
                                    key={point.snapshotId}
                                    cx={70 + (index / (points.length - 1)) * 710}
                                    cy={170 - (value / chart.maximum) * 150}
                                    r={point.upstreamChanged || point.denominatorChanged ? 5 : 3}
                                    fill="currentColor"
                                >
                                    <title>
                                        {point.generatedAt}:{' '}
                                        {point.totals.metrics.overallProgress.numerator}/{' '}
                                        {point.totals.metrics.overallProgress.denominator} files
                                        {point.upstreamChanged ? '; upstream revision changed' : ''}
                                        {point.denominatorChanged ? '; denominator changed' : ''}
                                    </title>
                                </circle>
                            );
                        })}
                        <text x={70} y={195}>
                            {points[0].generatedAt.slice(0, 10)}
                        </text>
                        <text x={790} y={195} textAnchor="end">
                            {points.at(-1)?.generatedAt.slice(0, 10)}
                        </text>
                    </svg>
                </figure>
            ))}
            <details>
                <summary>Historical counts and revision changes</summary>
                <table>
                    <thead>
                        <tr>
                            <th>Date</th>
                            <th>Passing / applicable files</th>
                            <th>Change</th>
                        </tr>
                    </thead>
                    <tbody>
                        {points.map((point) => (
                            <tr key={point.snapshotId}>
                                <td>{point.generatedAt.slice(0, 10)}</td>
                                <td>
                                    {point.totals.metrics.overallProgress.numerator} /{' '}
                                    {point.totals.applicable} (
                                    {point.totals.metrics.overallProgress.percent?.toFixed(2) ??
                                        'unavailable'}
                                    %)
                                </td>
                                <td>
                                    {[
                                        point.upstreamChanged && 'Upstream revision',
                                        point.denominatorChanged && 'Denominator',
                                    ]
                                        .filter(Boolean)
                                        .join(', ') || 'Same inventory basis'}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </details>
        </section>
    );
}
