import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inventory, hash } from './inventory.mjs';
import { sourceDirectory, sourcePin, command } from './sources.mjs';
import { executeUpstream, executionBarrier, controlledEnvironment } from './execute.mjs';
import { finishReport, writeJson } from './report.mjs';
import { execute } from '../runner/execute.mjs';
import { runPool } from '../runner/pool.mjs';
import { progress } from '../runner/progress.mjs';
import { executableSha256, pinnedNode, root, runtimeAdapter } from '../runner/runtimes.mjs';

function optionsFrom(arguments_) {
    const options = {
        jobs: 1,
        timeout: 10000,
        shard: '1/1',
        runtimeArguments: [],
        buildConfig: 'unspecified',
        nodeReference: process.execPath,
    };
    const names = {
        '--mode': 'mode',
        '--suite': 'suite',
        '--runtime': 'runtime',
        '--jobs': 'jobs',
        '--timeout': 'timeout',
        '--shard': 'shard',
        '--filter': 'filter',
        '--limit': 'limit',
        '--report': 'report',
        '--logs': 'logs',
        '--node-reference': 'nodeReference',
        '--build-config': 'buildConfig',
    };
    for (let index = 0; index < arguments_.length; index++) {
        const name = arguments_[index];
        if (name === '--') continue;
        if (name === '--inventory-only') options.inventoryOnly = true;
        else if (name === '--release') options.release = true;
        else if (name === '--javascript-only') options.javascriptOnly = true;
        else if (name in names) {
            const value = arguments_[++index];
            if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
            options[names[name]] = value;
        } else throw new Error(`Unknown compatibility argument: ${name}`);
    }
    if (!['node', 'wpt'].includes(options.suite)) throw new Error('--suite must be node or wpt');
    if (!options.report) throw new Error('--report is required');
    for (const name of ['jobs', 'timeout', 'limit']) {
        if (options[name] === undefined) continue;
        options[name] = Number(options[name]);
        if (!Number.isSafeInteger(options[name]) || options[name] < 1)
            throw new Error(`Invalid ${name}`);
    }
    const shard = options.shard.match(/^(\d+)\/(\d+)$/);
    if (
        !shard ||
        Number(shard[1]) < 1 ||
        Number(shard[1]) > Number(shard[2]) ||
        Number(shard[2]) > 10000
    ) {
        throw new Error('Invalid --shard; use 1/N through N/N');
    }
    options.shardIndex = Number(shard[1]) - 1;
    options.shardCount = Number(shard[2]);
    return options;
}

export function selectedForShard(id, index, count) {
    return Number.parseInt(hash(id).slice(0, 8), 16) % count === index;
}

async function metadata(runtime, options) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-compatibility-metadata-'));
    try {
        const probe = path.join(temporary, 'metadata.mjs');
        await fs.writeFile(
            probe,
            'console.log(JSON.stringify({ version: process.version, versions: process.versions }));\n',
        );
        const output = await execute(runtime.executable, [probe], {
            cwd: temporary,
            env: controlledEnvironment(temporary),
            timeout: 10000,
        });
        if (output.code !== 0 || output.failure || output.signal)
            throw new Error('Cannot read Tuki build metadata');
        const value = JSON.parse(output.stdout.trim());
        const commit = value.versions.tukiCommitHash;
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit ?? '')) {
            throw new Error(
                'Compatibility reports require a Tuki binary with an embedded commit SHA',
            );
        }
        const libjsRevision = value.versions.libjs;
        if (!/^[0-9a-f]{40}$/.test(libjsRevision ?? '')) {
            throw new Error('Cannot verify the binary LibJS revision');
        }
        return {
            tuki: { commit, version: value.version },
            libjsRevision,
            references: { node: await sourcePin('node'), wpt: await sourcePin('wpt') },
            platform: process.platform,
            architecture: process.arch,
            build: {
                configuration: options.buildConfig,
                binarySha256: await executableSha256(runtime.executable),
                typescript: options.javascriptOnly ? false : null,
            },
            harnessCommit: await command('git', ['rev-parse', 'HEAD'], { cwd: root }),
        };
    } finally {
        await fs.rm(temporary, { recursive: true, force: true });
    }
}

function initialResult(entry) {
    return {
        id: entry.id,
        suite: entry.suite,
        file: entry.file,
        group: entry.group,
        applicability: entry.applicability,
        status: entry.applicability === 'not-applicable' ? 'not-applicable' : 'not-executed',
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.suite === 'wpt'
            ? {
                  environment: entry.environment,
                  upstreamVariants: entry.variants.length,
                  upstreamType: entry.type,
              }
            : {}),
        attempted: false,
        subtestsComplete: false,
    };
}

export async function main(arguments_) {
    const options = optionsFrom(arguments_);
    const started = performance.now();
    console.error(`Inventorying pinned ${options.suite} sources`);
    const upstream = await inventory(options.suite);
    const runtime = await runtimeAdapter(options);
    const build = await metadata(runtime, options);
    const node =
        options.nodeReference.includes('/') || options.nodeReference.includes('\\')
            ? path.resolve(options.nodeReference)
            : options.nodeReference;
    if (options.suite === 'node' && !options.inventoryOnly) {
        const version = await command(node, ['--version']);
        if (version !== pinnedNode)
            throw new Error(`Reference requires ${pinnedNode}, received ${version}`);
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    const results = upstream.entries.map(initialResult);
    const journalPath = `${options.report}.jsonl`;
    await fs.mkdir(path.dirname(path.resolve(journalPath)), { recursive: true });
    const journal = await fs.open(journalPath, 'w');
    let journalWrites = Promise.resolve();
    let infrastructureFailures = 0;
    let selected = upstream.entries
        .map((entry, index) => ({ entry, index }))
        .filter(
            ({ entry }) =>
                entry.applicability !== 'not-applicable' &&
                selectedForShard(entry.id, options.shardIndex, options.shardCount) &&
                (!options.filter || entry.id.includes(options.filter)),
        );
    if (options.limit) selected = selected.slice(0, options.limit);
    if (options.inventoryOnly) selected = [];
    const base = {
        schemaVersion: 1,
        metadata: build,
        inventory: {
            source: upstream.source,
            digest: upstream.digest,
            method: upstream.method,
            sourceFileCount: upstream.sourceFileCount,
            testFileCount: upstream.entries.length,
            ...(upstream.manifestSha256 ? { manifestSha256: upstream.manifestSha256 } : {}),
        },
        selection: {
            shard: options.shard,
            filter: options.filter ?? null,
            limit: options.limit ?? null,
            inventoryOnly: Boolean(options.inventoryOnly),
        },
        limitations: [
            'File units and observed subtest units are separate. Registration can be incomplete.',
            'Node tests use unmodified upstream common helpers. Missing helper dependencies can block API assertions.',
            'WPT any.js runs are standalone shell projections, not browser or Worker conformance.',
            'HTML/Worker drivers, WPT server substitutions, and Test262 execution are currently blocked.',
            'Unreviewed WPT relevance remains in the provisional applicable denominator.',
            'Public API member coverage is unavailable without a reliable complete API inventory.',
        ],
    };
    const report = () =>
        finishReport({
            ...base,
            generatedAt: new Date().toISOString(),
            wallTimeMs: performance.now() - started,
            resources: {
                coordinatorPeakRssBytes: process.resourceUsage().maxRSS * 1024,
                childPeakRssBytes: null,
            },
            infrastructureFailures,
            results,
        });
    // Write an inventory checkpoint before running any untrusted test. If the job
    // is killed hard, this report and the completed journal records still exist.
    await writeJson(options.report, report());
    const meter = progress(`${options.suite} files classified`, selected.length);
    let completed = 0;
    let checkpointAt = performance.now();
    try {
        await runPool(
            selected,
            options.jobs,
            async ({ entry, index }) => {
                const begin = performance.now();
                const barrier = executionBarrier(entry);
                let outcome;
                try {
                    outcome = barrier
                        ? { status: 'blocked', reason: barrier }
                        : await executeUpstream(entry, {
                              directory: sourceDirectory(upstream.source),
                              runtime,
                              node,
                              timeout: options.timeout,
                              logs: options.logs,
                              signal: controller.signal,
                          });
                } catch (error) {
                    const knownBarrier =
                        /WPT resource|Worker-specific|ENOENT.*(?:resources|common)|Source changed/.test(
                            error.message,
                        );
                    if (!knownBarrier) infrastructureFailures++;
                    outcome = {
                        status: 'blocked',
                        reason: knownBarrier
                            ? 'WPT requires an unavailable resource loader or execution environment'
                            : 'Compatibility orchestration failed; inspect private artifact logs',
                    };
                    meter.message(`BLOCKED ${entry.id}: ${error.message}`);
                }
                results[index] = {
                    ...results[index],
                    ...outcome,
                    rawStatus: outcome.status,
                    durationMs: performance.now() - begin,
                };
                // Serialize journal writes to prevent large records interleaving.
                journalWrites = journalWrites.then(() =>
                    journal.write(JSON.stringify(results[index]) + '\n'),
                );
                await journalWrites;
                completed++;
                meter.advance();
                if (completed % 100 === 0 && performance.now() - checkpointAt > 30000) {
                    checkpointAt = performance.now();
                    await writeJson(options.report, report());
                }
            },
            controller.signal,
        );
    } finally {
        meter.finish();
        await journalWrites;
        await journal.close();
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
        const final = report();
        await writeJson(options.report, final);
        console.log(
            JSON.stringify({
                totals: final.totals,
                completeness: final.completeness,
                wallTimeMs: final.wallTimeMs,
                resources: final.resources,
            }),
        );
    }
    return controller.signal.aborted ? 130 : infrastructureFailures ? 2 : 0;
}
