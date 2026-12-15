import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { conformanceCases } from './discover.mjs';
import { execute, parseProtocol, processFailure } from './execute.mjs';
import { executableSha256, pinnedNode, root, runtimeAdapter } from './runtimes.mjs';
import { applyExpectation, failureSnapshot, libjsExpectation } from './expectations.mjs';
import { runPool } from './pool.mjs';
import { progress } from './progress.mjs';

function optionsFrom(arguments_) {
    const options = {
        jobs: 2,
        timeout: 10000,
        mode: 'runtime',
        files: [],
        runtimeArguments: [],
    };

    const values = {
        '--runtime': 'runtime',
        '--adapter': 'adapter',
        '--filter': 'filter',
        '--suite': 'suite',
        '--test-name': 'testName',
        '--jobs': 'jobs',
        '--timeout': 'timeout',
        '--report': 'report',
        '--mode': 'mode',
    };

    for (let index = 0; index < arguments_.length; index++) {
        const argument = arguments_[index];
        if (argument === '--') continue;
        if (argument === '--runtime-arg') {
            const value = arguments_[++index];

            if (value === undefined) throw new Error('Missing value for --runtime-arg');

            options.runtimeArguments.push(value);
        } else if (argument in values) {
            const value = arguments_[++index];
            if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
            options[values[argument]] = value;
        } else if (argument === '--release') options.release = true;
        else if (argument === '--javascript-only') options.javascriptOnly = true;
        else if (argument === '--keep-failed') options.keepFailed = true;
        else if (argument === '--help') options.help = true;
        else if (argument.startsWith('-')) throw new Error(`Unknown argument: ${argument}`);
        else options.files.push(argument);
    }

    for (const key of ['jobs', 'timeout']) {
        options[key] = Number(options[key]);
        if (!Number.isSafeInteger(options[key]) || options[key] < 1)
            throw new Error(`Invalid ${key}`);
    }
    if (!['runtime', 'differential', 'npm', 'wpt'].includes(options.mode))
        throw new Error(`Invalid mode: ${options.mode}`);
    return options;
}

// WPT tests that load other scripts are classic scripts that share global declarations.
// The adapter evaluates the scripts and the test as one script with indirect eval.
async function classicScript(files) {
    const sources = [];

    for (const file of files) {
        sources.push(await fs.readFile(file, 'utf8'));
    }

    return sources.join('\n;\n');
}

async function prepare(entry, options) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tuki-conformance-'));

    try {
        const work = path.join(temporary, 'work');
        await fs.mkdir(work);
        if (entry.fixture) {
            await fs.cp(path.join(root, entry.fixture), work, { recursive: true });
            await fs.cp(path.join(root, 'tests/harness'), path.join(temporary, 'harness'), {
                recursive: true,
            });
        }
        if (entry.setup) {
            const setup = await import(pathToFileURL(path.join(root, entry.setup)).href);
            await setup.prepare(work);
        }

        let file = entry.fixture ? path.join(work, entry.entry) : entry.file;
        if (entry.kind === 'wpt') {
            const driver = path.join(temporary, 'driver.mjs');
            const adapter = pathToFileURL(path.join(root, 'tests/wpt/adapter.mjs')).href;
            const test = entry.scripts.length
                ? { classicScript: await classicScript([...entry.scripts, file]) }
                : { module: pathToFileURL(file).href };

            test.placeholders = entry.placeholders;
            test.fixtures = entry.fixtures;
            test.allVariants = entry.allVariants;
            await fs.writeFile(
                driver,
                `import { runWpt } from ${JSON.stringify(adapter)};\nawait runWpt(${JSON.stringify(test)}, ${JSON.stringify(entry.expectedFailures)});\n`,
            );
            file = driver;
        } else if (entry.kind === 'harness') {
            const driver = path.join(temporary, 'driver.mjs');
            const harness = JSON.stringify(
                pathToFileURL(path.join(root, 'tests/harness/mod.mjs')).href,
            );
            const nodeAdapter =
                (options.adapter ?? (options.runtime === 'node' ? 'node' : 'tuki')) === 'node';
            // Node's Windows console can swallow writes after tests mutate intrinsics.
            // Capture a synchronous protocol writer, then restore the console before tests.
            const bootstrap = nodeAdapter
                ? `import { writeSync } from 'node:fs';\nconst originalLog = console.log;\nconsole.log = message => writeSync(1, message + '\\n');\nconst { run } = await import(${harness});\nconsole.log = originalLog;\n`
                : `import { run } from ${harness};\n`;
            const upstream = entry.upstreamSource
                ? `globalThis.__tukiUpstreamSource = ${JSON.stringify(entry.upstreamSource)};\n`
                : '';

            await fs.writeFile(
                driver,
                `${bootstrap}${upstream}await import(${JSON.stringify(pathToFileURL(file).href)});\nawait run({ filter: ${JSON.stringify(options.testName ?? '')} });\n`,
            );
            file = driver;
        }

        return { temporary, work, file };
    } catch (error) {
        await fs.rm(temporary, { recursive: true, force: true });
        throw error;
    }
}

function verifyScenario(entry, output) {
    if (output.failure || output.signal || processFailure(output) === 'rust-panic')
        return processFailure(output);
    const expected =
        process.platform === 'win32' && entry.windowsCode !== undefined
            ? entry.windowsCode
            : (entry.code ?? 0);
    if (output.code !== expected) return `exit: expected ${expected}, received ${output.code}`;
    if (entry.stdout !== undefined && output.stdout.replaceAll('\r\n', '\n') !== entry.stdout)
        return 'stdout differs';
    for (const marker of entry.stderrIncludes ?? []) {
        if (!output.stderr.includes(marker)) return `stderr missing ${JSON.stringify(marker)}`;
    }

    for (const marker of entry.stderrExcludes ?? []) {
        if (output.stderr.includes(marker)) return `stderr contains ${JSON.stringify(marker)}`;
    }
    if (
        entry.complete &&
        output.stdout.split(/\r?\n/).filter((line) => line === '@@TUKI_SCENARIO_COMPLETE@@')
            .length !== 1
    )
        return 'Missing or duplicate scenario completion record';
    if (entry.expectedAssertions !== undefined) {
        const assertions = output.stdout
            .split(/\r?\n/)
            .filter((line) => line.startsWith('@@TUKI_ASSERT@@'));
        if (
            assertions.length !== entry.expectedAssertions ||
            assertions.some((line, index) => line !== '@@TUKI_ASSERT@@' + (index + 1))
        )
            return 'Scenario assertion execution count differs';
    }
    if (expected === 0 && entry.stderrEmpty && output.stderr) return 'Unexpected stderr';

    return null;
}

async function runEntry(entry, runtime, options) {
    if (entry.platforms && !entry.platforms.includes(process.platform))
        return { id: entry.id, status: 'skip', reason: entry.platformReason };
    const prepared = await prepare(entry, options);

    let result;

    try {
        const arguments_ = [...runtime.arguments, prepared.file, ...(entry.arguments ?? [])];

        const output = await execute(runtime.executable, arguments_, {
            cwd: prepared.work,
            timeout: entry.timeout ?? options.timeout,
            env: { ...process.env, ...(entry.env ?? {}) },
        });

        let failure;

        let records;
        if (entry.kind === 'harness' || entry.kind === 'wpt') {
            failure = processFailure(output);

            try {
                records = parseProtocol(output, { filtered: Boolean(options.testName) });
                if (records.some((record) => ['fail', 'xpass'].includes(record.status)))
                    failure ??= 'test-failure';
            } catch (error) {
                failure ??= error.message;
            }
        } else {
            failure = verifyScenario(entry, output);
        }
        if (!failure && entry.checkFiles) {
            for (const [filename, expected] of Object.entries(entry.checkFiles)) {
                if ((await fs.readFile(path.join(prepared.work, filename), 'utf8')) !== expected)
                    failure = `File ${filename} differs`;
            }
        }
        if (!failure && ['differential', 'npm'].includes(options.mode)) {
            const node = await execute(
                process.execPath,
                [prepared.file, ...(entry.arguments ?? [])],
                { cwd: prepared.work, timeout: entry.timeout ?? options.timeout },
            );

            const { compare } = await import('./compare.mjs');
            failure = compare(entry, output, node);

            if (!failure && options.mode === 'npm') {
                records = output.stdout
                    .trimEnd()
                    .split(/\r?\n/)
                    .map((line, id) => ({
                        id,
                        name: JSON.parse(line).name,
                        status: 'pass',
                    }));
            }
        }
        result = {
            id: entry.id,
            status: failure ? 'fail' : 'pass',
            failure,
            records,
            output,
            command: [runtime.executable, ...arguments_],
        };
        if (runtime.name === 'tuki') {
            result = applyExpectation(
                result,
                // Module URLs keep Windows short names, which only the non-native form does.
                failureSnapshot(result, realpathSync(prepared.temporary)),
                libjsExpectation(entry.id),
            );
        }
        if (failure && options.keepFailed) result.retained = prepared.temporary;
    } finally {
        if (!result?.retained) await fs.rm(prepared.temporary, { recursive: true, force: true });
    }

    return result;
}

export async function main(arguments_ = process.argv.slice(2)) {
    const modeIndex = arguments_.indexOf('--mode');
    if (modeIndex >= 0 && arguments_[modeIndex + 1] === 'compatibility') {
        const { main: compatibilityMain } = await import('../compatibility/main.mjs');
        return compatibilityMain(arguments_);
    }
    const options = optionsFrom(arguments_);
    if (options.help) {
        console.log(
            'Usage: pnpm test:runtime [files...] [--runtime PATH] [--adapter tuki|node|generic] [--release] [--javascript-only] [--filter TEXT] [--suite NAME] [--test-name TEXT] [--jobs N] [--timeout MS] [--report FILE] [--keep-failed]',
        );

        return 0;
    }
    if (['differential', 'npm'].includes(options.mode) && process.version !== pinnedNode)
        throw new Error(
            `Differential tests require Node ${pinnedNode}, received ${process.version}`,
        );
    const runtime = await runtimeAdapter(options);
    if (options.report && runtime.name === 'tuki') {
        runtime.binarySha256 = await executableSha256(runtime.executable);
    }

    if (options.mode === 'npm') {
        try {
            await fs.access(path.join(root, 'tests/npm-smoke/node_modules/lodash'));
        } catch {
            throw new Error('Install the pinned smoke packages with pnpm test:npm:install');
        }
    }

    let entries = await conformanceCases();
    if (options.mode === 'wpt') {
        const manifest = JSON.parse(
            await fs.readFile(path.join(root, 'tests/wpt/manifest.json'), 'utf8'),
        );

        const { createHash } = await import('node:crypto');

        for (const [file, hash] of Object.entries(manifest.files)) {
            const actual = createHash('sha256')
                .update(await fs.readFile(path.join(root, 'tests/wpt/vendor', file)))
                .digest('hex');
            if (actual !== hash) throw new Error('WPT vendored file checksum differs: ' + file);
        }

        for (const test of manifest.tests) {
            const source = await fs.readFile(
                path.join(root, 'tests/wpt/vendor', test.file),
                'utf8',
            );

            if (/^\/\/ META: variant=/m.test(source) && !test.allVariants)
                throw new Error(`WPT shell adapter does not support variants: ${test.file}`);

            test.fixtureData = {};

            for (const fixture of test.fixtures ?? []) {
                if (!(fixture in manifest.files))
                    throw new Error(`WPT fixture is not checksummed: ${fixture}`);

                const name = path.posix.relative(path.posix.dirname(test.file), fixture);

                test.fixtureData[name] = await fs.readFile(
                    path.join(root, 'tests/wpt/vendor', fixture),
                    'utf8',
                );
            }

            test.scripts = [];

            for (const [, script] of source.matchAll(/^\/\/ META: script=(.+)$/gm)) {
                const file = script.startsWith('/')
                    ? path.posix.join(test.vendorRoot ?? '', script.slice(1))
                    : path.posix.join(path.posix.dirname(test.file), script);

                // Scripts are vendored and checksummed like the tests that load them.
                if (!(file in manifest.files))
                    throw new Error(`WPT script ${file} is not vendored for ${test.file}`);

                test.scripts.push(path.join(root, 'tests/wpt/vendor', file));
            }
        }

        entries = manifest.tests.map((test) => ({
            id: 'wpt/' + test.file,
            suite: 'wpt',
            mode: 'wpt',
            kind: 'wpt',
            file: path.join(root, 'tests/wpt/vendor', test.file),
            scripts: test.scripts,
            placeholders: test.placeholders ?? [],
            fixtures: test.fixtureData,
            allVariants: test.allVariants ?? false,
            expectedFailures: runtime.name === 'tuki' ? test.expectedFailures : {},
            runtimes: ['tuki', 'node', 'generic'],
        }));
    }

    for (const file of options.files) {
        const filename = path.resolve(file);
        if (
            !entries.some((entry) => entry.file === filename || entry.id === file) &&
            file.endsWith('.test.mjs')
        ) {
            await fs.access(filename);
            entries.push({
                id: file,
                suite: 'explicit',
                file: filename,
                kind: 'harness',
                runtimes: ['tuki', 'node', 'generic'],
            });
        }
    }
    entries = entries.filter((entry) => {
        if ((entry.mode ?? 'runtime') !== options.mode) return false;
        if (options.testName && entry.kind !== 'harness') return false;
        if (!(entry.runtimes ?? ['tuki']).includes(runtime.name)) return false;
        if (entry.typescript !== undefined && entry.typescript !== !options.javascriptOnly)
            return false;
        if (options.suite && entry.suite !== options.suite) return false;
        if (
            options.files.length &&
            !options.files.some(
                (file) => entry.id === file || path.resolve(root, file) === entry.file,
            )
        )
            return false;
        if (options.filter && !`${entry.id} ${entry.suite}`.includes(options.filter)) return false;

        return true;
    });
    if (!entries.length) throw new Error('No applicable test files selected');

    const results = new Array(entries.length);
    const meter = progress(`${options.mode} files`, entries.length);

    // Drain each parallel batch before entering an exclusive scenario.
    for (let begin = 0; begin < entries.length;) {
        if (entries[begin].serial) {
            try {
                results[begin] = await runEntry(entries[begin], runtime, options);
            } catch (error) {
                results[begin] = {
                    id: entries[begin].id,
                    status: 'fail',
                    failure: error.stack,
                };
            }

            meter.advance();
            begin++;
            continue;
        }

        let end = begin;
        while (end < entries.length && !entries[end].serial) end++;
        await runPool(entries.slice(begin, end), options.jobs, async (_, offset) => {
            const index = begin + offset;

            try {
                results[index] = await runEntry(entries[index], runtime, options);
            } catch (error) {
                results[index] = {
                    id: entries[index].id,
                    status: 'fail',
                    failure: error.stack,
                };
            }
            meter.advance();
        });
        begin = end;
    }
    meter.finish();

    const reportedResults = results.filter(
        (result) => !options.testName || result.status !== 'pass' || result.records?.length !== 0,
    );

    let selected = 0;

    const counts = { pass: 0, fail: 0, skip: 0, xfail: 0, xpass: 0 };

    const fileCounts = { pass: 0, fail: 0, skip: 0, xfail: 0, xpass: 0 };

    for (const result of reportedResults) {
        fileCounts[result.status]++;

        if (!result.records) counts[result.status]++;

        selected += result.records ? result.records.length : result.status === 'skip' ? 0 : 1;
        console.log(
            `${result.status.toUpperCase()} ${result.id}${result.reason ? ` (${result.reason})` : ''}`,
        );

        for (const record of result.records ?? []) {
            if (record.status !== 'pass')
                console.log(
                    `  ${record.status}: ${record.name}${record.reason ? ` (${record.reason})` : ''}${record.error ? `\n${record.error}` : ''}`,
                );
            counts[record.status]++;
        }
        if (result.failure) {
            console.error(
                `  ${result.failure}\n${result.output?.stdout ?? ''}\n${result.output?.stderr ?? ''}`,
            );
            console.error(
                `  Reproduce: ${JSON.stringify([process.execPath, path.join(root, 'tests/runner/main.mjs'), '--mode', options.mode, '--runtime', runtime.executable, '--filter', result.id, ...(options.javascriptOnly ? ['--javascript-only'] : [])])}`,
            );
            if (result.retained) console.error(`  Retained: ${result.retained}`);
        }
    }
    if (selected === 0) throw new Error('No tests matched the test name filter');
    console.log(
        JSON.stringify({ files: reportedResults.length, fileCounts, tests: selected, counts }),
    );
    if (options.report) {
        const report = path.resolve(options.report);
        await fs.mkdir(path.dirname(report), { recursive: true });
        await fs.writeFile(
            report,
            JSON.stringify(
                { runtime, options, fileCounts, counts, results: reportedResults },
                null,
                2,
            ) + '\n',
        );
    }

    return fileCounts.fail || fileCounts.xpass || counts.fail || counts.xpass ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main()
        .then((code) => {
            process.exitCode = code;
        })
        .catch((error) => {
            console.error(error.stack);
            process.exitCode = 2;
        });
}
