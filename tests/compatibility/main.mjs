import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inventory, hash } from './inventory.mjs';
import { sourceDirectory, sourcePin, command } from './sources.mjs';
import {
    adaptNodeFixture,
    controlledEnvironment,
    copyFixtureTree,
    executeUpstream,
    executionBarrier,
} from './execute.mjs';
import { defaultWptHost, startWptServer } from './wpt-server.mjs';
import { finishReport, statuses, writeJson } from './report.mjs';
import { execute } from '../runner/execute.mjs';
import { runPool } from '../runner/pool.mjs';
import { executableSha256, pinnedNode, root, runtimeAdapter } from '../runner/runtimes.mjs';

function optionsFrom(arguments_) {
    const options = {
        jobs: 1,
        timeout: 10000,
        shard: '1/1',
        runtimeArguments: [],
        buildConfig: 'unspecified',
        nodeReference: process.execPath,
        wptHost: defaultWptHost,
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
        '--wpt-host': 'wptHost',
    };
    for (let index = 0; index < arguments_.length; index++) {
        const name = arguments_[index];
        if (name === '--') continue;
        if (name === '--inventory-only') options.inventoryOnly = true;
        else if (name === '--resume') options.resume = true;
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
    if (options.resume && options.inventoryOnly) throw new Error('--resume requires execution');
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(options.wptHost))
        throw new Error('Invalid --wpt-host');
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

// process.version is a Node compatibility field, not the Tuki release version.
export function tukiReleaseVersion(versions) {
    const version = versions?.tuki;
    if (
        typeof version !== 'string' ||
        !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)
    ) {
        throw new Error('Cannot verify the binary Tuki release version');
    }
    return version;
}

export async function metadata(runtime, options) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-compatibility-metadata-'));
    try {
        const probe = path.join(temporary, 'metadata.mjs');
        await fs.writeFile(probe, 'console.log(JSON.stringify(process.versions));\n');
        const output = await execute(runtime.executable, [probe], {
            cwd: temporary,
            env: controlledEnvironment(temporary),
            timeout: 10000,
        });
        if (output.code !== 0 || output.failure || output.signal)
            throw new Error('Cannot read Tuki build metadata');
        const value = JSON.parse(output.stdout.trim());
        const version = tukiReleaseVersion(value);
        const commit = value.tukiCommitHash;
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit ?? '')) {
            throw new Error(
                'Compatibility reports require a Tuki binary with an embedded commit SHA',
            );
        }
        const libjsRevision = value.libjs;
        if (!/^[0-9a-f]{40}$/.test(libjsRevision ?? '')) {
            throw new Error('Cannot verify the binary LibJS revision');
        }
        return {
            tuki: { commit, version },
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

// Verify each runtime's actual common helper before running thousands of tests.
// Its exit-time checks are part of the smoke test: printing a marker alone is
// insufficient if the process exits unsuccessfully.
async function checkNodeCommon(directory, node, runtime) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-compatibility-common-'));
    try {
        const probe = path.join(temporary, 'probe.cjs');
        await copyFixtureTree(path.join(directory, 'test'), path.join(temporary, 'test'));
        await adaptNodeFixture(temporary);
        for (const [name, executable, fixture] of [
            ['Node reference', node, directory],
            ['Tuki', runtime.executable, temporary],
        ]) {
            const common = path.resolve(fixture, 'test/common/index.js');
            await fs.writeFile(probe, `require(${JSON.stringify(common)});\n`);
            const env = controlledEnvironment(temporary);
            if (name === 'Tuki') env.NODE_SKIP_FLAG_CHECK = '1';
            const output = await execute(executable, [probe], {
                cwd: temporary,
                env,
                timeout: 10000,
            });
            if (output.code !== 0 || output.signal || output.failure) {
                throw new Error(
                    `${name} failed the upstream Node common helper preflight (${output.failure ?? output.signal ?? output.code}):\n${output.stderr}\n${output.stdout}`,
                );
            }
        }
        console.error('Node common helper preflight passed on both runtimes');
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

function duration(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return hours ? `${hours}h ${minutes}m ${remainder}s` : `${minutes}m ${remainder}s`;
}

function compatibilityProgress(suite, total, restored, stream = process.stderr) {
    const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
    const active = new Map();
    const started = performance.now();
    const tty = Boolean(stream.isTTY);
    let completed = 0;
    let referenceTimeouts = 0;
    let last = -Infinity;
    let lines = 0;
    function count(result) {
        completed++;
        counts[result.status]++;
        if (result.reference?.status === 'timeout') referenceTimeouts++;
    }
    for (const result of restored) count(result);
    const initial = completed;
    function clear() {
        if (!tty || !lines) return;
        stream.write('\r\x1b[2K' + '\x1b[1A\r\x1b[2K'.repeat(lines - 1));
        lines = 0;
    }
    function render(force = false) {
        const now = performance.now();
        if (!force && now - last < (tty ? 250 : 15000)) return;
        last = now;
        const elapsed = now - started;
        const rate = elapsed > 0 ? ((completed - initial) * 1000) / elapsed : 0;
        const remaining = total - completed;
        const eta = remaining === 0 ? '0s' : rate > 0 ? duration((remaining / rate) * 1000) : '?';
        const percent = total ? ((completed / total) * 100).toFixed(1) : '100.0';
        const output = [
            `${suite} files: ${completed}/${total} (${percent}%) | ${rate.toFixed(2)} files/s`,
            `elapsed ${duration(elapsed)} | ETA ${eta}`,
            `pass ${counts.passed} | fail ${counts.failed} | timeout ${counts.timeout} | crash ${counts.crash}`,
            `skip ${counts['platform-skip']} | cancelled ${counts['not-executed']}`,
            `unsupported ${counts.unsupported} | blocked ${counts.blocked} | reference timeouts ${referenceTimeouts}`,
        ];
        for (const status of ['expected-failure', 'unexpected-pass', 'not-applicable']) {
            if (counts[status]) output.push(`${status}: ${counts[status]}`);
        }
        if (initial) output.push(`Restored ${initial} completed files from journal`);
        for (const [id, begin] of active) {
            output.push(`  [${duration(now - begin)}] ${id.replace(/[\x00-\x1f\x7f]/g, '?')}`);
        }
        clear();
        if (tty) {
            const columns = Math.max(1, (stream.columns || 120) - 1);
            const maxLines = Math.max(1, (stream.rows || 24) - 1);
            const shown =
                output.length > maxLines
                    ? [
                          ...output.slice(0, maxLines - 1),
                          `… ${output.length - maxLines + 1} more lines`,
                      ]
                    : output;
            const visible = shown.map((line) =>
                line.length > columns ? line.slice(0, Math.max(0, columns - 1)) + '…' : line,
            );
            // Long summaries remain available in non-interactive CI logs.
            stream.write(visible.join('\n'));
            lines = visible.length;
        } else {
            stream.write(output.join('\n') + '\n');
        }
    }
    render(true);
    const timer = setInterval(() => render(true), tty ? 1000 : 15000);
    return {
        start(id) {
            active.set(id, performance.now());
            render();
        },
        advance(result) {
            active.delete(result.id);
            count(result);
            render();
        },
        message(message) {
            clear();
            stream.write(message + '\n');
            if (tty) render(true);
        },
        finish() {
            clearInterval(timer);
            render(true);
            if (tty) stream.write('\n');
        },
    };
}

// The JSONL journal remains the source of truth, including after a hard kill.
// Never reuse results from a different binary, harness, inventory, or selection.
async function openJournal(filename, identity, resume, selected, results) {
    const identityPath = filename + '.meta.json';
    if (!resume) {
        const journal = await fs.open(filename, 'w');
        try {
            await writeJson(identityPath, identity);
            return { journal, restored: [] };
        } catch (error) {
            await journal.close();
            throw error;
        }
    }
    let previous;
    try {
        previous = JSON.parse(await fs.readFile(identityPath, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT')
            throw new Error(
                'Cannot resume: no journal identity found; start a new run without --resume',
            );
        throw error;
    }
    if (JSON.stringify(previous) !== JSON.stringify(identity)) {
        throw new Error(
            'Cannot resume: build, harness, reference, timeout, logs or selection changed',
        );
    }
    const raw = await fs.readFile(filename, 'utf8');
    const complete = raw.slice(0, raw.lastIndexOf('\n') + 1);
    const indexes = new Map(selected.map(({ entry, index }) => [entry.id, index]));
    const restored = new Map();
    for (const line of complete.split('\n')) {
        if (!line) continue;
        const record = JSON.parse(line);
        const index = indexes.get(record.id);
        if (index === undefined || !statuses.includes(record.status)) {
            throw new Error('Invalid compatibility journal record: ' + record.id);
        }
        // Interrupted tests and orchestration errors must be retried.
        if (
            record.status === 'not-executed' ||
            record.reason === 'Compatibility orchestration failed; inspect private artifact logs'
        ) {
            restored.delete(record.id);
            continue;
        }
        restored.set(record.id, record);
    }
    for (const [id, record] of restored) results[indexes.get(id)] = record;
    // Discard only an incomplete trailing record before appending.
    if (raw !== complete) {
        const temporary = filename + '.resume.tmp';
        await fs.writeFile(temporary, complete);
        await fs.rename(temporary, filename);
    }
    return { journal: await fs.open(filename, 'a'), restored: [...restored.values()] };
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
        await checkNodeCommon(sourceDirectory(upstream.source), node, runtime);
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const results = upstream.entries.map(initialResult);
    const journalPath = `${options.report}.jsonl`;
    await fs.mkdir(path.dirname(path.resolve(journalPath)), { recursive: true });
    let journalWrites = Promise.resolve();
    let checkpointWrites = Promise.resolve();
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
            'Node reference fixtures are unmodified. Tuki fixtures adapt the common helper crypto and OpenSSL capability checks and disable its redundant flag respawn; assertions are unchanged. Missing helper dependencies can block API assertions.',
            'WPT window variants run on the main thread as standalone shell projections, not as browser documents.',
            'WPT dedicated worker variants run in native Workers. Their META scripts are concatenated because importScripts() is unavailable.',
            'WPT tests read their upstream page URL through a location record. fetch() does not resolve relative URLs against it.',
            'The runtime trusts the WPT test certificate authority through NODE_EXTRA_CA_CERTS. Its certificates name only web-platform.test hosts, so HTTPS requests fail with another --wpt-host.',
            'Tests that require HTML documents or shared, service, or ShadowRealm workers are not applicable.',
            'ECMAScript language conformance is out of scope and belongs to upstream LibJS. WebAssembly remains applicable.',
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
    const referenceBinary =
        options.suite === 'node' && !options.inventoryOnly
            ? await command(node, ['-p', 'process.execPath'])
            : null;
    const identity = {
        metadata: build,
        inventory: base.inventory,
        selection: base.selection,
        timeout: options.timeout,
        wptHost: options.suite === 'wpt' ? options.wptHost : null,
        logs: options.logs ? path.resolve(options.logs) : null,
        referenceBinary: referenceBinary ? await executableSha256(referenceBinary) : null,
        harnessChanges: hash(
            await command('git', ['diff', 'HEAD', '--', 'tests'], {
                cwd: root,
                maxOutput: 64 * 1024 * 1024,
            }),
        ),
    };
    const { journal, restored } = await openJournal(
        journalPath,
        identity,
        options.resume,
        selected,
        results,
    );
    const pending = selected.filter(({ index }) => results[index].status === 'not-executed');
    let meter;
    let wptServer;
    let serverDirectory;
    let completed = restored.length;
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    let checkpointAt = performance.now();
    try {
        // Preserve a full inventory checkpoint, including restored results.
        await writeJson(options.report, report());
        if (options.suite === 'wpt' && pending.length) {
            serverDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-wpt-server-'));
            console.error(`Starting the upstream WPT server for ${options.wptHost}`);
            wptServer = await startWptServer(
                sourceDirectory(upstream.source),
                options.wptHost,
                serverDirectory,
            );
        }
        meter = compatibilityProgress(options.suite, selected.length, restored);
        await runPool(
            pending,
            options.jobs,
            async ({ entry, index }) => {
                meter.start(entry.id);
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
                              server: wptServer,
                              timeout: options.timeout,
                              logs: options.logs,
                              signal: controller.signal,
                          });
                } catch (error) {
                    const knownBarrier = /^WPT resource .* returned \d+$|ENOENT.*common/.test(
                        error.message,
                    );
                    if (!knownBarrier) infrastructureFailures++;
                    outcome = {
                        status: 'blocked',
                        reason: knownBarrier
                            ? 'A required upstream resource could not be loaded'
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
                    journal.writeFile(JSON.stringify(results[index]) + '\n'),
                );
                await journalWrites;
                completed++;
                meter.advance(results[index]);
                if (completed % 100 === 0 && performance.now() - checkpointAt > 30000) {
                    checkpointAt = performance.now();
                    checkpointWrites = checkpointWrites.then(() =>
                        writeJson(options.report, report()),
                    );
                    await checkpointWrites;
                }
            },
            controller.signal,
        );
    } finally {
        meter?.finish();
        await wptServer?.stop();
        if (serverDirectory) await fs.rm(serverDirectory, { recursive: true, force: true });
        await journalWrites;
        await journal.close();
        await checkpointWrites;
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
