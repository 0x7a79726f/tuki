import fs from 'node:fs/promises';
import path from 'node:path';
import { acquire, command, sourcePin } from '../../tests/compatibility/sources.mjs';
import { execute } from '../../tests/runner/execute.mjs';
import { executableSha256, pinnedNode, root } from '../../tests/runner/runtimes.mjs';
import { exportSnapshot, mergeReports, writeJson } from '../../tests/compatibility/report.mjs';
import { exportBenchmarks } from './benchmarks.mjs';

const [runtimeValue, nodeValue, resumeFlag] = process.argv.slice(2);
if (resumeFlag && resumeFlag !== '--resume') throw new Error('Unknown report generation option');
if (!runtimeValue || !nodeValue) {
    throw new Error('Usage: generate.mjs RELEASE_TUKI PINNED_NODE');
}
const runtime = path.resolve(runtimeValue);
const node = path.resolve(nodeValue);
const artifacts = path.join(root, 'artifacts/reports');
const privateDirectory = path.join(artifacts, 'private');
const compatibility = path.join(artifacts, 'compatibility');
await fs.mkdir(privateDirectory, { recursive: true });

async function run(name, executable, arguments_, allowedCodes = [0]) {
    console.log(`Running ${name}`);
    const output = await execute(executable, arguments_, { cwd: root, timeout: 1200000 });
    await writeJson(path.join(privateDirectory, `${name}.json`), output);
    if (output.failure || output.signal || !allowedCodes.includes(output.code)) {
        throw new Error(`${name} failed; inspect artifacts/reports/private/${name}.json`);
    }
    return output;
}

const version = await run('node-version', node, ['--version']);
if (version.stdout.trim() !== pinnedNode) throw new Error(`Use the pinned reference ${pinnedNode}`);
await fs.access(runtime);
for (const suite of ['node', 'wpt']) {
    console.log(`Verifying ${suite} source cache`);
    await acquire(suite);
}
const runner = path.join(root, 'tests/runner/main.mjs');
const common = [
    '--mode',
    'compatibility',
    '--runtime',
    runtime,
    '--node-reference',
    node,
    '--build-config',
    'release-default',
    '--jobs',
    '1',
    '--timeout',
    '10000',
];
const nodeReports = [];
const binarySha256 = await executableSha256(runtime);
const harnessCommit = await command('git', ['rev-parse', 'HEAD'], { cwd: root });
const nodePin = await sourcePin('node');
for (const group of ['buffer', 'fs', 'stream', 'url']) {
    const report = path.join(privateDirectory, `node-${group}.json`);
    let saved;
    if (resumeFlag) {
        try {
            saved = JSON.parse(await fs.readFile(report, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    const reusable =
        saved?.metadata.build.binarySha256 === binarySha256 &&
        saved?.metadata.harnessCommit === harnessCommit &&
        saved?.inventory.source.revision === nodePin.revision &&
        saved?.selection.filter === `test/parallel/test-${group}-` &&
        saved?.selection.limit === 8 &&
        saved.results.filter(
            (entry) => entry.applicability !== 'not-applicable' && entry.status !== 'not-executed',
        ).length === 8;
    if (reusable) console.log(`Reusing completed ${group} trial for the same binary`);
    else {
        await run(`node-${group}-run`, node, [
            runner,
            ...common,
            '--suite',
            'node',
            '--filter',
            `test/parallel/test-${group}-`,
            '--limit',
            '8',
            '--report',
            report,
            '--logs',
            path.join(privateDirectory, `node-${group}-logs`),
        ]);
    }
    nodeReports.push(JSON.parse(await fs.readFile(report, 'utf8')));
}
const nodeReport = mergeReports(nodeReports);
await writeJson(path.join(privateDirectory, 'node.json'), nodeReport);
await exportSnapshot(nodeReport, compatibility);

const wptFile = path.join(privateDirectory, 'wpt.json');
await run('wpt-run', node, [
    runner,
    ...common,
    '--suite',
    'wpt',
    '--report',
    wptFile,
    '--logs',
    path.join(privateDirectory, 'wpt-logs'),
]);
const wptReport = JSON.parse(await fs.readFile(wptFile, 'utf8'));
await exportSnapshot(wptReport, compatibility);

const npmRaw = path.join(privateDirectory, 'npm-raw.json');
await run(
    'npm-run',
    node,
    [runner, '--mode', 'npm', '--runtime', runtime, '--jobs', '1', '--report', npmRaw],
    [0, 1],
);
const npmFile = path.join(privateDirectory, 'npm.json');
await run('npm-import', node, ['tests/compatibility/import-npm.mjs', npmRaw, wptFile, npmFile]);
await exportSnapshot(JSON.parse(await fs.readFile(npmFile, 'utf8')), compatibility);

const benchmarkFile = path.join(artifacts, 'benchmarks/url-release.json');
await fs.mkdir(path.dirname(benchmarkFile), { recursive: true });
await run('url-benchmark', 'python3', [
    'examples/bench/url.py',
    '--tuki',
    runtime,
    '--node',
    node,
    '--rounds',
    '7',
    '--output',
    benchmarkFile,
]);
const benchmark = JSON.parse(await fs.readFile(benchmarkFile, 'utf8'));
if (
    benchmark.binaries.tuki.sha256 !== wptReport.metadata.build.binarySha256 ||
    benchmark.binaries.tuki.sha256 !== (await executableSha256(runtime))
) {
    throw new Error('Measured executable changed during report generation');
}
benchmark.measurement = {
    generatedAt: new Date().toISOString(),
    tuki: wptReport.metadata.tuki,
    libjsRevision: wptReport.metadata.libjsRevision,
    build: wptReport.metadata.build,
};
await writeJson(benchmarkFile, benchmark);
await exportBenchmarks(
    [
        {
            file: benchmarkFile,
            sourceFile: 'artifacts/reports/benchmarks/url-release.json',
            id: 'url-release',
            title: 'URL and startup, measured release',
            historical: false,
        },
        {
            file: path.join(root, 'docs/benchmarks/url.json'),
            sourceFile: 'docs/benchmarks/url.json',
            id: 'url-historical',
            title: 'URL, historical Rust pattern backend',
            historical: true,
        },
        {
            file: path.join(root, 'docs/benchmarks/url-ada.json'),
            sourceFile: 'docs/benchmarks/url-ada.json',
            id: 'url-ada-historical',
            title: 'URL, historical Ada consolidation',
            historical: true,
        },
    ],
    path.join(artifacts, 'benchmarks/public/catalog.json'),
);
console.log(`Generated compatibility and benchmark data in ${artifacts}`);
