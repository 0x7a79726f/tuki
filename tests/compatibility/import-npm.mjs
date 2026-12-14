import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from '../runner/runtimes.mjs';
import { hash } from './inventory.mjs';
import { finishReport, writeJson } from './report.mjs';
import { metadata } from './main.mjs';

const started = performance.now();
const [input, measurement, output] = process.argv.slice(2);
if (!input || !measurement || !output) {
    throw new Error(
        'Usage: import-npm.mjs NPM_RUNNER_REPORT COMPANION_MEASUREMENT|--runtime OUTPUT',
    );
}
const raw = JSON.parse(await fs.readFile(input, 'utf8'));
if (raw.options?.mode !== 'npm' || raw.runtime?.name !== 'tuki') {
    throw new Error('Expected an npm runner report for Tuki');
}
const companion =
    measurement === '--runtime'
        ? {
              schemaVersion: 1,
              metadata: await metadata(raw.runtime, { buildConfig: 'release-default' }),
          }
        : JSON.parse(await fs.readFile(measurement, 'utf8'));
if (companion.schemaVersion !== 1) throw new Error('Expected a schema version 1 measurement');
if (
    !raw.runtime.binarySha256 ||
    raw.runtime.binarySha256 !== companion.metadata.build.binarySha256
) {
    throw new Error('The npm report and companion measurement must record the same binary hash');
}
const statuses = {
    pass: 'passed',
    fail: 'failed',
    xfail: 'expected-failure',
    xpass: 'unexpected-pass',
    skip: 'platform-skip',
};
const results = raw.results.map((result) => {
    if (!(result.status in statuses)) throw new Error('Unknown regression outcome');
    return {
        id: `npm/${result.id}`,
        suite: 'npm',
        group: 'selected package smoke fixtures',
        file: `tests/npm-smoke/${path.basename(result.id)}`,
        applicability: 'applicable',
        status: statuses[result.status],
        rawStatus: ['pass', 'xpass'].includes(result.status) ? 'passed' : 'failed',
        attempted: true,
        reason:
            result.status === 'pass'
                ? undefined
                : 'Selected npm smoke fixture did not pass; inspect private regression logs',
        subtestsComplete: result.status === 'pass' && Boolean(result.records?.length),
        subtests: (result.records ?? []).map((record) => {
            if (!(record.status in statuses)) throw new Error('Unknown regression subtest outcome');
            return { name: record.name, status: statuses[record.status] };
        }),
    };
});
const lock = await fs.readFile(path.join(root, 'tests/npm-smoke/pnpm-lock.yaml'));
await writeJson(
    output,
    finishReport({
        schemaVersion: 1,
        metadata: companion.metadata,
        generatedAt: new Date().toISOString(),
        inventory: {
            source: {
                suite: 'npm',
                repository: 'https://github.com/tukijs/tuki',
                revision: companion.metadata.harnessCommit,
            },
            digest: hash(lock),
            method: 'Selected pinned npm smoke fixtures from the existing strict runner',
            testFileCount: results.length,
        },
        selection: { curated: true },
        wallTimeMs: performance.now() - started,
        resources: {
            coordinatorPeakRssBytes: process.resourceUsage().maxRSS * 1024,
            childPeakRssBytes: null,
        },
        limitations: [
            'This inventory covers selected pinned smoke packages, not the npm ecosystem.',
            'The existing runner does not record execution duration. wallTimeMs covers import only.',
            'Raw outcomes and regression expectations remain distinct; expected failures are not passing behavior.',
        ],
        results,
    }),
);
