// Runs TypeScript through tsx with the runtime running this script. tsx installs its
// loader with module.registerHooks(), patches the CommonJS loader, enables source maps
// with process.setSourceMapsEnabled() and transforms files on an esbuild worker thread.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const smokeRoot = path.dirname(fileURLToPath(import.meta.url));
const tsxCli = require.resolve('tsx/cli');

function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

function check(name, operation) {
    try {
        report(name, operation());
    } catch (error) {
        report(name, { error: `${error.name}: ${error.message.split('\n')[0]}` });
    }
}

const files = {
    'package.json': '{ "type": "commonjs" }\n',
    'esm.mts': 'export const double = (value: number): number => value * 2;\n',
    'cjs.cts': 'exports.triple = (value: number): number => value * 3;\n',
    'main.ts': [
        "import { double } from './esm.mts';",
        "import { triple } from './cjs.cts';",
        '',
        'interface Result { double: number; triple: number }',
        '',
        'const result: Result = { double: double(2), triple: triple(2) };',
        'console.log(JSON.stringify(result));',
        '',
    ].join('\n'),
    'fail.ts': [
        'type Reason = string;',
        '',
        'function fail(reason: Reason): never {',
        '    throw new Error(reason);',
        '}',
        '',
        "fail('mapped');",
        '',
    ].join('\n'),
};

// The project lives next to the smoke node_modules so `tsx` resolves from it.
const work = fs.mkdtempSync(path.join(smokeRoot, '.tsx-'));

for (const [name, source] of Object.entries(files)) {
    fs.writeFileSync(path.join(work, name), source);
}

function run(arguments_) {
    const result = spawnSync(process.execPath, arguments_, {
        cwd: work,
        encoding: 'utf8',
        env: { ...process.env, TSX_DISABLE_CACHE: '1' },
    });

    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function output(arguments_) {
    const result = run(arguments_);

    if (result.status !== 0) {
        throw new Error(`exited with ${result.status}: ${result.stderr}`);
    }

    return JSON.parse(result.stdout);
}

// Stack formats differ between runtimes, so only the mapped location is compared.
function failure(arguments_) {
    const result = run(arguments_);

    return {
        status: result.status,
        message: /Error: mapped/.test(result.stderr),
        original: /fail\.ts:4:11/.test(result.stderr),
    };
}

try {
    check('tsx CLI runs ES module and CommonJS TypeScript', () => output([tsxCli, 'main.ts']));
    check('--import tsx registers the loader in process', () =>
        output(['--import', 'tsx', 'main.ts']),
    );
    check('--require tsx/cjs with --import tsx/esm', () =>
        output(['--require', 'tsx/cjs', '--import', 'tsx/esm', 'main.ts']),
    );
    check('errors thrown under the tsx CLI map to TypeScript lines', () =>
        failure([tsxCli, 'fail.ts']),
    );
    check('errors thrown under --import tsx map to TypeScript lines', () =>
        failure(['--import', 'tsx', 'fail.ts']),
    );
} finally {
    fs.rmSync(work, { recursive: true, force: true });
}
