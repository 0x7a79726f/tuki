import fs from 'node:fs/promises';
import path from 'node:path';
import { hash } from './inventory.mjs';
import { publicResult } from './public-data.mjs';

export const statuses = [
    'passed',
    'failed',
    'expected-failure',
    'unexpected-pass',
    'unsupported',
    'blocked',
    'timeout',
    'crash',
    'platform-skip',
    'not-applicable',
    'not-executed',
];

const executedStatuses = new Set([
    'passed',
    'failed',
    'expected-failure',
    'unexpected-pass',
    'timeout',
    'crash',
]);

export function ratio(numerator, denominator) {
    return {
        numerator,
        denominator,
        percent: denominator ? (numerator / denominator) * 100 : null,
    };
}

export function summarize(results) {
    const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
    let applicable = 0;
    let unreviewed = 0;
    let executed = 0;
    let attempted = 0;
    let durationMs = 0;
    let knownSubtests = 0;
    let passedSubtests = 0;
    let unknownSubtestFiles = 0;
    const subtestCounts = Object.fromEntries(statuses.map((status) => [status, 0]));

    for (const result of results) {
        if (!Object.hasOwn(counts, result.status))
            throw new Error(`Invalid status: ${result.status}`);
        counts[result.status]++;
        if (result.applicability !== 'not-applicable' && result.status !== 'platform-skip') {
            applicable++;
            if (result.applicability === 'review') unreviewed++;
            if (
                executedStatuses.has(result.status) ||
                result.assertionsExecuted ||
                (result.status === 'unsupported' && result.attempted)
            )
                executed++;
        }
        if (result.attempted) attempted++;
        durationMs += result.durationMs ?? 0;
        if (!result.subtestsComplete && result.applicability !== 'not-applicable') {
            unknownSubtestFiles++;
        }
        for (const subtest of result.subtests ?? []) {
            if (!Object.hasOwn(subtestCounts, subtest.status))
                throw new Error('Invalid subtest status');
            subtestCounts[subtest.status]++;
            knownSubtests++;
            if (['passed', 'unexpected-pass'].includes(subtest.status)) passedSubtests++;
        }
    }

    const passed = counts.passed + counts['unexpected-pass'];
    return {
        unit: 'upstream test files',
        inventory: results.length,
        applicable,
        unreviewed,
        executed,
        attempted,
        counts,
        durationMs,
        metrics: {
            applicableCoverage: ratio(applicable, results.length),
            executionCoverage: ratio(executed, applicable),
            executedPassRate: ratio(passed, executed),
            overallProgress: ratio(passed, applicable),
        },
        subtests: {
            unit: 'observed registered subtests',
            known: knownSubtests,
            counts: subtestCounts,
            passed: passedSubtests,
            filesWithUnknownInventory: unknownSubtestFiles,
            completeInventory: unknownSubtestFiles === 0,
            observedPassRate: ratio(passedSubtests, knownSubtests),
        },
        publicApiCoverage: {
            available: false,
            reason: 'No versioned, complete public API member inventory is available; test counts do not measure API implementation',
        },
    };
}

export function finishReport(report) {
    const results = [...report.results].sort((left, right) =>
        left.id.localeCompare(right.id, 'en'),
    );
    if (new Set(results.map((result) => result.id)).size !== results.length) {
        throw new Error('Duplicate result identifiers');
    }
    const groups = {};
    for (const group of [...new Set(results.map((result) => result.group))].sort()) {
        groups[group] = summarize(results.filter((result) => result.group === group));
    }
    const totals = summarize(results);

    return {
        ...report,
        schemaVersion: 1,
        totals,
        groups,
        completeness: {
            inventory: 'complete',
            run: totals.counts['not-executed'] ? 'partial' : 'complete',
            execution: totals.executed === totals.applicable ? 'complete' : 'partial',
            classification: totals.unreviewed ? 'provisional' : 'reviewed',
            subtests: totals.subtests.completeInventory ? 'complete' : 'unknown',
        },
        results,
    };
}

export function mergeReports(reports) {
    if (!reports.length) throw new Error('No reports to merge');
    if (reports.some((report) => report.schemaVersion !== 1))
        throw new Error('Unsupported report schema');
    const first = reports[0];
    const identity = (report) =>
        JSON.stringify({
            schemaVersion: report.schemaVersion,
            metadata: report.metadata,
            inventory: report.inventory,
        });
    if (reports.some((report) => identity(report) !== identity(first))) {
        throw new Error('Cannot merge different builds, platforms, upstream pins, or inventories');
    }
    const results = new Map();
    for (const report of reports) {
        if (report.results.length !== first.results.length)
            throw new Error('Truncated shard inventory');
        for (const result of report.results) {
            const previous = results.get(result.id);
            if (
                previous &&
                previous.status !== 'not-executed' &&
                result.status !== 'not-executed' &&
                JSON.stringify(previous) !== JSON.stringify(result)
            ) {
                throw new Error(`Overlapping shard results: ${result.id}`);
            }
            if (!previous || previous.status === 'not-executed') results.set(result.id, result);
        }
    }
    if (results.size !== first.results.length)
        throw new Error('Shard inventory identifiers differ');

    return finishReport({
        ...first,
        generatedAt: reports
            .map((report) => report.generatedAt)
            .sort()
            .at(-1),
        selection: {
            mergedShards: reports
                .map((report) => report.selection)
                .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en')),
        },
        wallTimeMs: reports.reduce((sum, report) => sum + report.wallTimeMs, 0),
        resources: {
            coordinatorPeakRssBytes: Math.max(
                ...reports.map((report) => report.resources.coordinatorPeakRssBytes),
            ),
            childPeakRssBytes: null,
        },
        results: [...results.values()],
    });
}

export async function writeJson(filename, value) {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    const temporary = `${filename}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(value) + '\n');
    await fs.rename(temporary, filename);
}

export async function exportSnapshot(input, directory) {
    if (input.schemaVersion !== 1) throw new Error('Unsupported report schema');
    const report = finishReport({ ...input, results: input.results.map(publicResult) });
    const { metadata } = report;
    const seriesBuild = {
        configuration: metadata.build.configuration,
        typescript: metadata.build.typescript ?? null,
    };
    const key = `${report.inventory.source.suite}-${metadata.platform}-${metadata.architecture}-${hash(JSON.stringify(seriesBuild)).slice(0, 12)}`;
    const snapshotId = `${report.generatedAt.replaceAll(/[^0-9TZ]/g, '')}-${metadata.tuki.commit.slice(0, 12)}-${hash(JSON.stringify(report)).slice(0, 12)}`;
    const relative = `snapshots/${key}/${snapshotId}`;
    const details = {};
    const { results, ...aggregate } = report;
    for (const group of Object.keys(report.groups)) {
        const entries = results.filter((result) => result.group === group);
        const chunks = [];
        for (let index = 0; index < entries.length; index += 250) {
            const filename = `${hash(group).slice(0, 16)}-${index / 250}.json`;
            await writeJson(
                path.join(directory, relative, filename),
                entries.slice(index, index + 250),
            );
            chunks.push(`${relative}/${filename}`);
        }
        details[group] = chunks;
    }
    await writeJson(path.join(directory, relative, 'summary.json'), { ...aggregate, details });
    const catalogPath = path.join(directory, 'catalog.json');
    let catalog = { schemaVersion: 1, reports: [] };
    try {
        catalog = JSON.parse(await fs.readFile(catalogPath, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const history = catalog.reports
        .filter((entry) => entry.key === key)
        .sort((a, b) => a.generatedAt.localeCompare(b.generatedAt, 'en'));
    const previous = history.at(-1);
    const entry = {
        key,
        snapshotId,
        suite: report.inventory.source.suite,
        platform: metadata.platform,
        architecture: metadata.architecture,
        build: metadata.build,
        generatedAt: report.generatedAt,
        commit: metadata.tuki.commit,
        source: report.inventory.source,
        inventoryDigest: report.inventory.digest,
        completeness: report.completeness,
        totals: report.totals,
        upstreamChanged: Boolean(
            previous && previous.source.revision !== report.inventory.source.revision,
        ),
        denominatorChanged: Boolean(
            previous && previous.totals.applicable !== report.totals.applicable,
        ),
        summary: `${relative}/summary.json`,
    };
    catalog.reports = catalog.reports.filter((item) => item.snapshotId !== snapshotId);
    catalog.reports.push(entry);
    catalog.reports.sort(
        (a, b) =>
            a.generatedAt.localeCompare(b.generatedAt, 'en') || a.key.localeCompare(b.key, 'en'),
    );
    // Keep one latest complete pointer per platform/build. Partial snapshots are visible
    // in history but never displace a complete snapshot.
    catalog.latest = {};
    for (const item of catalog.reports) {
        if (item.completeness.run === 'complete') catalog.latest[item.key] = item.snapshotId;
    }
    await writeJson(catalogPath, catalog);
    return entry;
}
