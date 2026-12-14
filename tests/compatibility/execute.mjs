import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execute, parseProtocol } from '../runner/execute.mjs';
import { root } from '../runner/runtimes.mjs';
import { hash } from './inventory.mjs';

const webApiNames = new Set([
    'Blob',
    'File',
    'FileReader',
    'Fetch',
    'fetch',
    'Request',
    'Response',
    'Headers',
    'FormData',
    'WebSocket',
    'ReadableStream',
    'WritableStream',
    'TransformStream',
    'CompressionStream',
    'DecompressionStream',
    'PerformanceObserver',
    'performance',
    'MessageChannel',
    'MessagePort',
    'EventSource',
    'WebTransport',
    'WebAssembly',
]);

function missingWebApi(message) {
    const match = /(?:^|ReferenceError: )['"]?(\w+)['"]? is not defined/.exec(message ?? '');
    return match && webApiNames.has(match[1]) ? match[1] : null;
}

export function controlledEnvironment(temporary) {
    // Do not inherit tokens, registry credentials, NODE_OPTIONS, proxies, or host HOME.
    const environment = {
        PATH: process.env.PATH ?? '',
        HOME: temporary,
        USERPROFILE: temporary,
        TMPDIR: temporary,
        TMP: temporary,
        TEMP: temporary,
        LANG: 'C.UTF-8',
        TZ: 'UTC',
        NODE_TEST_DIR: temporary,
    };
    for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC']) {
        if (process.env[key]) environment[key] = process.env[key];
    }
    return environment;
}

export function classifyProcess(output) {
    if (output.failure === 'cancelled') return { status: 'not-executed', reason: 'Run cancelled' };
    if (output.failure === 'timeout')
        return { status: 'timeout', reason: 'Process deadline exceeded' };
    if (
        output.signal ||
        output.code === 101 ||
        /panicked at|----- Native stack trace -----/.test(output.stderr)
    ) {
        return { status: 'crash', reason: 'Process signal or native panic' };
    }
    if (output.failure)
        return { status: 'blocked', reason: 'Process launch or output collection failed' };
    if (
        /ERR_UNKNOWN_BUILTIN_MODULE|ERR_MODULE_NOT_FOUND|Cannot (?:find|resolve) (?:module|package)|Unknown (?:built-in|builtin|module)|(?:module|Module).*(?:not found|not supported)|unrecognized (?:option|argument)|unexpected argument/.test(
            output.stderr,
        )
    ) {
        return {
            status: 'unsupported',
            reason: 'Required module or CLI functionality is unavailable',
        };
    }
    const missing = missingWebApi(output.stderr);
    if (missing)
        return { status: 'unsupported', reason: `Required Web API is unavailable: ${missing}` };
    if (output.code !== 0)
        return { status: 'failed', reason: 'Upstream test process exited unsuccessfully' };
    if (/(?:^|\n)1\.\.0\s*#\s*Skipped|(?:^|\n)#\s*Skipped:/.test(output.stdout)) {
        return {
            status: 'platform-skip',
            reason: 'Upstream helper explicitly skipped this host configuration',
        };
    }
    return { status: 'passed' };
}

// An error while evaluating Node's shared bootstrap helper is not evidence that
// the test's own assertions ran. Only classify known initialization failures
// whose top stack frame is in the shared helper; leave ordinary assertions alone.
export function classifyNodeProcess(output) {
    const outcome = classifyProcess(output);
    if (outcome.status !== 'failed') return outcome;
    const lines = output.stderr.split(/\r?\n/);
    const frame = lines.find((line) => /^\s*at\s/.test(line));
    const helper = frame?.match(/[\\/]test[\\/]common[\\/]index\.js:(\d+):\d+/);
    if (!helper || Number(helper[1]) > 200) return outcome;
    const error = lines[0] ?? '';
    if (
        /^(?:TypeError|ReferenceError):/.test(error) &&
        /process\.config|process\.umask|(?:get|set)DefaultAutoSelectFamilyAttemptTimeout|not a function|is not defined|Cannot access property|Cannot read properties/.test(
            error,
        )
    ) {
        return { status: 'blocked', reason: 'Upstream Node common helper could not initialize' };
    }
    return outcome;
}

export function wptOutcome(output) {
    const process = classifyProcess(output);
    const subtests = [];
    for (const line of output.stdout.split(/\r?\n/)) {
        if (!line.startsWith('@@TUKI_WPT_SUBTEST@@')) continue;
        const record = JSON.parse(line.slice('@@TUKI_WPT_SUBTEST@@'.length));
        // PRECONDITION_FAILED (4) reports an unavailable optional feature.
        if (typeof record.name !== 'string' || ![0, 1, 2, 3, 4].includes(record.status)) {
            throw new Error('Invalid WPT subtest record');
        }
        subtests.push({
            name: record.name,
            status:
                record.status === 1 && missingWebApi(record.message)
                    ? 'unsupported'
                    : ['passed', 'failed', 'timeout', 'blocked', 'unsupported'][record.status],
        });
    }
    if (process.status !== 'passed') {
        return { ...process, subtests, subtestsComplete: false };
    }
    const statuses = output.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith('@@TUKI_WPT_STATUS@@'));
    if (statuses.length !== 1) {
        return {
            status: 'blocked',
            reason: 'Official WPT harness did not complete',
            subtests,
            subtestsComplete: false,
        };
    }
    const harnessStatus = JSON.parse(statuses[0].slice('@@TUKI_WPT_STATUS@@'.length)).status;
    if (harnessStatus !== 0) {
        return {
            status: harnessStatus === 2 ? 'timeout' : 'blocked',
            reason: 'Official WPT harness reported an error or incomplete registration',
            subtests,
            subtestsComplete: false,
        };
    }
    try {
        const records = parseProtocol(output);
        if (records.length !== subtests.length) throw new Error('WPT result count mismatch');
    } catch {
        return {
            status: 'blocked',
            reason: 'Invalid or missing completion protocol',
            subtests,
            subtestsComplete: false,
        };
    }
    const failureStatus = ['timeout', 'blocked', 'failed', 'unsupported'].find((status) =>
        subtests.some((result) => result.status === status),
    );
    return {
        status: failureStatus ?? 'passed',
        ...(failureStatus
            ? {
                  reason:
                      failureStatus === 'unsupported'
                          ? 'Required API or optional feature is unavailable'
                          : 'Upstream assertions failed',
              }
            : {}),
        subtests,
        subtestsComplete: true,
        assertionsExecuted: true,
    };
}

export function executionBarrier(entry) {
    if (entry.suite === 'node') {
        if (entry.section === 'internet') return 'Uncontrolled external networking is disabled';
        if (['message', 'pseudo-tty'].includes(entry.section)) {
            return 'Requires the upstream output comparator or pseudo-terminal driver';
        }
        if (entry.section === 'wpt')
            return 'Node WPT driver requires its own manifest and built Node checkout';
        if (entry.environment)
            return 'Upstream Env metadata requires a reviewed environment allowlist';
        if (entry.flags.length) return 'Required Node CLI flags have no verified Tuki equivalent';
        return null;
    }
    if (entry.type !== 'testharness')
        return `Upstream ${entry.type} execution driver is unavailable`;
    if (!entry.file.endsWith('.any.js'))
        return 'HTML, Window, or Worker wrapper execution is unavailable';
    return null;
}

function localResource(directory, file, resource) {
    const resolved = path.resolve(
        directory,
        resource.startsWith('/')
            ? `.${resource}`
            : path.posix.join(path.posix.dirname(file), resource),
    );
    if (!resolved.startsWith(directory + path.sep) || /[?#]|\.sub\./.test(resource)) {
        throw new Error(
            'WPT resource requires server substitution or unsupported resource resolution',
        );
    }
    return resolved;
}

async function wptScripts(directory, entry) {
    const source = await fs.readFile(path.join(directory, entry.file), 'utf8');
    if (hash(source) !== entry.sha256) throw new Error('Source changed after inventory');
    const globals = source.match(/^\/\/\s*META:\s*global=(.+)$/m)?.[1];
    if (
        globals &&
        !globals.split(',').some((value) => ['window', 'jsshell'].includes(value.trim()))
    ) {
        throw new Error('Worker-specific global requires its upstream execution environment');
    }
    const scripts = [];
    for (const match of source.matchAll(/^\/\/\s*META:\s*script=(.+)$/gm)) {
        const resource = localResource(directory, entry.file, match[1].trim());
        scripts.push(await fs.readFile(resource, 'utf8'));
    }
    scripts.push(source);
    return scripts;
}

function queries(entry) {
    return [
        ...new Set(
            entry.variants.map((variant) => {
                const url = variant[0] ?? `/${entry.file}`;
                const index = url.indexOf('?');
                return index < 0 ? '' : url.slice(index);
            }),
        ),
    ].sort();
}

// Native recursive copies avoid a JS filesystem round trip for every fixture.
// APFS and reflink-capable Linux filesystems can share immutable data blocks;
// both copies still have independent writable files. Never use hard links.
export async function copyFixtureTree(source, destination) {
    const args =
        process.platform === 'darwin'
            ? ['-cRP', source, destination]
            : process.platform === 'linux'
              ? ['-RP', '--preserve=mode,timestamps', '--reflink=auto', source, destination]
              : null;
    if (args) {
        const result = await execute('cp', args, { timeout: 1200000 });
        if (!result.failure && !result.signal && result.code === 0) return;
        // Older/non-GNU cp implementations or unsupported clone operations.
        await fs.rm(destination, { recursive: true, force: true });
    }
    await fs.cp(source, destination, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
    });
}

export async function executeUpstream(entry, context) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-compatibility-'));
    const started = performance.now();
    const logs = [];
    const options = {
        cwd: temporary,
        env: controlledEnvironment(temporary),
        timeout: context.timeout,
        signal: context.signal,
    };

    try {
        if (entry.suite === 'node') {
            // Copy only Node's test tree. Every process gets independent fixtures and
            // common helpers, including __dirname writes and subprocess fixtures.
            async function prepareTree(name) {
                const work = path.join(temporary, name);
                await fs.mkdir(work);
                await copyFixtureTree(
                    path.join(context.directory, 'test'),
                    path.join(work, 'test'),
                );
                const file = path.join(work, entry.file);
                if (hash(await fs.readFile(file)) !== entry.sha256) {
                    throw new Error('Source changed after inventory');
                }
                return {
                    file,
                    options: { ...options, cwd: work, env: controlledEnvironment(work) },
                };
            }
            const referenceTree = await prepareTree('reference');
            const baseline = await execute(
                context.node,
                [...entry.flags, referenceTree.file],
                referenceTree.options,
            );
            logs.push({ runtime: 'node', output: baseline });
            const reference = classifyProcess(baseline);
            if (reference.status === 'not-executed') return reference;
            if (reference.status !== 'passed') {
                return {
                    status: reference.status === 'platform-skip' ? 'platform-skip' : 'blocked',
                    reason:
                        reference.status === 'platform-skip'
                            ? reference.reason
                            : 'Pinned Node reference could not validate this test in the selected environment',
                    reference: { status: reference.status },
                    subtestsComplete: false,
                    attempted: false,
                };
            }
            // The reference has finished; release its entire fixture tree before
            // preparing Tuki's independent copy to reduce peak temporary storage.
            await fs.rm(referenceTree.options.cwd, { recursive: true, force: true });
            if (context.signal.aborted) return { status: 'not-executed', reason: 'Run cancelled' };
            const runtimeTree = await prepareTree('runtime');
            const output = await execute(
                context.runtime.executable,
                [runtimeTree.file],
                runtimeTree.options,
            );
            logs.push({ runtime: 'tuki', output });
            return {
                ...classifyNodeProcess(output),
                reference: { status: 'passed' },
                attempted: true,
                subtestsComplete: false,
            };
        }

        const scripts = await wptScripts(context.directory, entry);
        const harnessSource = await fs.readFile(
            path.join(context.directory, 'resources/testharness.js'),
            'utf8',
        );
        const results = [];
        for (const search of queries(entry)) {
            if (context.signal.aborted) return { status: 'not-executed', reason: 'Run cancelled' };
            const driver = path.join(temporary, 'driver.mjs');
            const adapter = pathToFileURL(path.join(root, 'tests/wpt/adapter.mjs')).href;
            await fs.writeFile(
                driver,
                `import { runWptComprehensive } from ${JSON.stringify(adapter)};\nawait runWptComprehensive(${JSON.stringify({ harnessSource, scripts, search })});\n`,
            );
            const output = await execute(context.runtime.executable, [driver], options);
            logs.push({ search, output });
            results.push({ search, ...wptOutcome(output) });
        }
        const failure = results.find((result) => result.status !== 'passed');
        return {
            status: failure?.status ?? 'passed',
            ...(failure ? { reason: failure.reason ?? 'Upstream assertions failed' } : {}),
            attempted: true,
            assertionsExecuted: results.some((result) => result.assertionsExecuted),
            subtestsComplete:
                results.length > 0 && results.every((result) => result.subtestsComplete),
            subtests: results.flatMap((result) =>
                (result.subtests ?? []).map((subtest) => ({
                    ...subtest,
                    variant: result.search,
                })),
            ),
            variants: results.map(({ search, status }) => ({ search, status })),
        };
    } finally {
        try {
            if (context.logs) {
                await fs.mkdir(context.logs, { recursive: true });
                await fs.writeFile(
                    path.join(context.logs, `${hash(entry.id)}.json`),
                    JSON.stringify({ id: entry.id, durationMs: performance.now() - started, logs }),
                );
            }
        } finally {
            await fs.rm(temporary, { recursive: true, force: true });
        }
    }
}
