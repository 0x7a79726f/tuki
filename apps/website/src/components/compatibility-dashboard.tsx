'use client';

import { reportDate } from '@/lib/reports';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { HistoryCharts, OutcomeDistribution } from './compatibility-charts';
import {
    dataUrl,
    formatRatio,
    outcomeLabels,
    type Catalog,
    type Outcome,
    type Summary,
    type TestResult,
} from '@/lib/compatibility';

async function readJson<T>(file: string, signal: AbortSignal): Promise<T> {
    const response = await fetch(dataUrl(file), { signal });
    if (!response.ok) throw new Error(`Report data could not be loaded (${response.status})`);
    return response.json();
}

export function CompatibilityDashboard({ suite }: { suite: 'node' | 'wpt' | 'npm' }) {
    const [catalog, setCatalog] = useState<Catalog>();
    const [series, setSeries] = useState('');
    const [snapshotId, setSnapshotId] = useState('');
    const [summaryResponse, setSummaryResponse] = useState<{
        snapshotId: string;
        value: Summary;
    }>();
    const [group, setGroup] = useState('');
    const [detailResponse, setDetailResponse] = useState<{ key: string; value: TestResult[] }>();
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState<Outcome | ''>('');
    const [error, setError] = useState('');
    const [page, setPage] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        readJson<Catalog>('catalog.json', controller.signal)
            .then((value) => {
                if (controller.signal.aborted) return;
                if (value.schemaVersion !== 1 || !Array.isArray(value.reports))
                    throw new Error('Unsupported report catalog');
                setCatalog(value);
                const first = value.reports.find((report) => report.suite === suite);
                if (first) setSeries(first.key);
            })
            .catch((failure: Error) => {
                if (!controller.signal.aborted) setError(failure.message);
            });
        return () => controller.abort();
    }, [suite]);

    const reports = useMemo(
        () => catalog?.reports.filter((report) => report.suite === suite) ?? [],
        [catalog, suite],
    );
    const history = useMemo(
        () => reports.filter((report) => report.key === series),
        [reports, series],
    );
    const snapshot =
        history.find((report) => report.snapshotId === snapshotId) ??
        history.find((report) => report.snapshotId === catalog?.latest[series]) ??
        history.at(-1);

    const summary =
        summaryResponse?.snapshotId === snapshot?.snapshotId ? summaryResponse?.value : undefined;
    const detailKey = summary && group && snapshot ? `${snapshot.snapshotId}/${group}` : '';
    const results = detailResponse?.key === detailKey ? detailResponse.value : [];
    const loadingDetails = Boolean(detailKey && detailResponse?.key !== detailKey);

    useEffect(() => {
        if (!snapshot) return;
        const controller = new AbortController();
        readJson<Summary>(snapshot.summary, controller.signal)
            .then((value) => {
                if (controller.signal.aborted) return;
                setSummaryResponse({ snapshotId: snapshot.snapshotId, value });
                setGroup('');
                setError('');
            })
            .catch((failure: Error) => {
                if (!controller.signal.aborted) setError(failure.message);
            });
        return () => controller.abort();
    }, [snapshot]);

    useEffect(() => {
        if (!summary || !group) return;
        const controller = new AbortController();
        // Read one group at a time, with bounded request concurrency. The homepage
        // and initial dashboard never download individual test results.
        async function loadDetails() {
            const entries: TestResult[] = [];
            for (const chunk of summary!.details[group]) {
                entries.push(...(await readJson<TestResult[]>(chunk, controller.signal)));
            }
            if (!controller.signal.aborted) setDetailResponse({ key: detailKey, value: entries });
        }
        loadDetails().catch((failure: Error) => {
            if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
    }, [summary, group, detailKey]);

    const filtered = results.filter(
        (result) =>
            (!status || result.status === status) &&
            `${result.id} ${result.reason ?? ''}`.toLowerCase().includes(query.toLowerCase()),
    );

    if (error) return <p role="alert">{error}</p>;
    if (!catalog) return <p role="status">Loading published compatibility reports...</p>;
    if (!reports.length)
        return (
            <div className="compatibility-empty">
                <p>
                    No {suite === 'wpt' ? 'Web standards' : suite === 'node' ? 'Node.js' : 'npm'}{' '}
                    compatibility report has been published.
                </p>
                <p>
                    {suite === 'npm'
                        ? 'The pinned npm smoke suite tests selected packages. It does not measure the npm ecosystem.'
                        : 'Missing reports do not imply passing tests or implemented APIs.'}
                </p>
                <Link href="/docs/compatibility-reporting">Generating and publishing reports</Link>
            </div>
        );

    const seriesOptions = [...new Map(reports.map((report) => [report.key, report])).values()];
    return (
        <>
            <div className="compatibility-controls">
                <label>
                    Platform and build
                    <select
                        value={series}
                        onChange={(event) => {
                            setSeries(event.target.value);
                            setSnapshotId('');
                        }}
                    >
                        {seriesOptions.map((report) => (
                            <option key={report.key} value={report.key}>
                                {report.platform} / {report.architecture} /{' '}
                                {report.build.configuration}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    Snapshot
                    <select
                        value={snapshot?.snapshotId ?? ''}
                        onChange={(event) => setSnapshotId(event.target.value)}
                    >
                        {[...history].reverse().map((report) => (
                            <option key={report.snapshotId} value={report.snapshotId}>
                                {reportDate(report.generatedAt)} (
                                {report.completeness.run ?? report.completeness.execution} run)
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            {snapshot && (
                <p className="compatibility-provenance">
                    <a href={`https://github.com/tukijs/tuki/commit/${snapshot.commit}`}>
                        Tuki {snapshot.commit.slice(0, 12)}
                    </a>
                    {' · '}
                    {reportDate(snapshot.generatedAt)}
                    {' · '}
                    <a href={`${snapshot.source.repository}/tree/${snapshot.source.revision}`}>
                        {suite === 'node'
                            ? `Node.js ${snapshot.source.version}`
                            : suite === 'npm'
                              ? 'Smoke fixtures'
                              : 'WPT'}{' '}
                        {snapshot.source.revision.slice(0, 12)}
                    </a>
                </p>
            )}
            {!summary ? (
                <p role="status">Loading summary...</p>
            ) : (
                <>
                    <p>
                        Run: {summary.completeness.run ?? 'unknown'}. Execution:{' '}
                        {summary.completeness.execution}. Applicability:{' '}
                        {summary.completeness.classification}. All counts below use upstream test
                        files unless labeled as subtests.
                    </p>
                    <dl className="compatibility-metrics">
                        <div>
                            <dt>
                                {suite === 'npm'
                                    ? 'Selected smoke inventory'
                                    : 'Upstream inventory'}
                            </dt>
                            <dd>{summary.totals.inventory.toLocaleString('en-US')} files</dd>
                        </div>
                        <div>
                            <dt>Applicable inventory</dt>
                            <dd>{formatRatio(summary.totals.metrics.applicableCoverage)}</dd>
                        </div>
                        <div>
                            <dt>Execution coverage</dt>
                            <dd>{formatRatio(summary.totals.metrics.executionCoverage)}</dd>
                        </div>
                        <div>
                            <dt>Pass rate among executed files</dt>
                            <dd>{formatRatio(summary.totals.metrics.executedPassRate)}</dd>
                        </div>
                        <div>
                            <dt>Progress across applicable files</dt>
                            <dd>{formatRatio(summary.totals.metrics.overallProgress)}</dd>
                        </div>
                    </dl>
                    <p>
                        {summary.totals.unreviewed.toLocaleString('en-US')} files have unreviewed
                        relevance and remain in the provisional denominator. Public API member
                        coverage is unavailable. Tests measure behavior; they do not establish how
                        many APIs are implemented.
                    </p>
                    <OutcomeDistribution totals={summary.totals} />
                    <HistoryCharts history={history} />
                    <h2>{suite === 'node' ? 'Modules and subsystems' : 'Standards'}</h2>
                    <div className="compatibility-table">
                        <table>
                            <thead>
                                <tr>
                                    <th>{suite === 'node' ? 'Subsystem' : 'Standard'}</th>
                                    <th>Inventory</th>
                                    <th>Executed</th>
                                    <th>Unsupported</th>
                                    <th>Blocked</th>
                                    <th>Passing / applicable files</th>
                                </tr>
                            </thead>
                            <tbody>
                                {Object.entries(summary.groups).map(([name, totals]) => (
                                    <tr key={name}>
                                        <th>
                                            <button
                                                type="button"
                                                className="compatibility-text-button"
                                                onClick={() => {
                                                    setGroup(name);
                                                    setPage(0);
                                                }}
                                            >
                                                {name}
                                            </button>
                                        </th>
                                        <td>{totals.inventory.toLocaleString('en-US')}</td>
                                        <td>{totals.executed.toLocaleString('en-US')}</td>
                                        <td>{totals.counts.unsupported.toLocaleString('en-US')}</td>
                                        <td>{totals.counts.blocked.toLocaleString('en-US')}</td>
                                        <td>{formatRatio(totals.metrics.overallProgress)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <h2>Individual results</h2>
                    <div className="compatibility-controls">
                        <label>
                            Group
                            <select
                                value={group}
                                onChange={(event) => {
                                    setGroup(event.target.value);
                                    setPage(0);
                                }}
                            >
                                <option value="">Select a group to load results</option>
                                {Object.keys(summary.groups).map((name) => (
                                    <option key={name}>{name}</option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Search
                            <input
                                type="search"
                                value={query}
                                onChange={(event) => {
                                    setQuery(event.target.value);
                                    setPage(0);
                                }}
                            />
                        </label>
                        <label>
                            Outcome
                            <select
                                value={status}
                                onChange={(event) => {
                                    setStatus(event.target.value as Outcome | '');
                                    setPage(0);
                                }}
                            >
                                <option value="">All outcomes</option>
                                {Object.entries(outcomeLabels).map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {loadingDetails ? (
                        <p role="status">Loading group results...</p>
                    ) : (
                        <>
                            <p>
                                {filtered.length.toLocaleString('en-US')} matching files. Showing{' '}
                                {Math.min(filtered.length, page * 50 + 1)} through{' '}
                                {Math.min(filtered.length, (page + 1) * 50)}.
                            </p>
                            <ul className="compatibility-results">
                                {filtered.slice(page * 50, (page + 1) * 50).map((result) => (
                                    <li key={result.id}>
                                        <a
                                            href={`${snapshot?.source.repository}/blob/${snapshot?.source.revision}/${result.file}`}
                                        >
                                            {result.file}
                                        </a>
                                        <p>
                                            {outcomeLabels[result.status]}
                                            {result.reason ? `: ${result.reason}` : ''}
                                        </p>
                                        {result.environment && (
                                            <p>
                                                Environment: {result.environment}. Upstream URL
                                                variants: {result.upstreamVariants}.
                                            </p>
                                        )}
                                        {!result.subtestsComplete && (
                                            <p>The complete subtest inventory is unknown.</p>
                                        )}
                                        {!!result.subtests?.length && (
                                            <details>
                                                <summary>
                                                    {result.subtests.length} observed subtests
                                                </summary>
                                                <ul>
                                                    {result.subtests.map((subtest, index) => (
                                                        <li key={index}>
                                                            {outcomeLabels[subtest.status]}:{' '}
                                                            {subtest.name}
                                                            {subtest.variant
                                                                ? ` (${subtest.variant})`
                                                                : ''}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </details>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            <div className="compatibility-controls">
                                <button
                                    type="button"
                                    disabled={!page}
                                    onClick={() => setPage(page - 1)}
                                >
                                    Previous
                                </button>
                                <button
                                    type="button"
                                    disabled={(page + 1) * 50 >= filtered.length}
                                    onClick={() => setPage(page + 1)}
                                >
                                    Next
                                </button>
                            </div>
                        </>
                    )}
                    <h2>Measurement limits</h2>
                    <p>
                        Observed subtests: {formatRatio(summary.totals.subtests.observedPassRate)}{' '}
                        passed.{' '}
                        {summary.totals.subtests.filesWithUnknownInventory.toLocaleString('en-US')}{' '}
                        files have an unknown complete subtest inventory.
                    </p>
                    <ul>
                        {summary.limitations.map((limitation) => (
                            <li key={limitation}>{limitation}</li>
                        ))}
                    </ul>
                    <p>
                        Generation and execution took {(summary.wallTimeMs / 1000).toFixed(1)}{' '}
                        seconds. LibJS revision:{' '}
                        <a
                            href={`https://github.com/LadybirdBrowser/ladybird/tree/${summary.metadata.libjsRevision}`}
                        >
                            {summary.metadata.libjsRevision.slice(0, 12)}
                        </a>
                        .
                    </p>
                    {summary.metadata.references && (
                        <p>
                            Pinned references: Node.js {summary.metadata.references.node.version},{' '}
                            WPT {summary.metadata.references.wpt.revision.slice(0, 12)}. Tuki
                            version: {summary.metadata.tuki.version}.
                        </p>
                    )}
                    <Link href="/docs/compatibility-reporting">
                        Scoring, source acquisition, and reproduction
                    </Link>
                </>
            )}
        </>
    );
}
