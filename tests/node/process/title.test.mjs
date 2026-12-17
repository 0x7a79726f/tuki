import { spawnSync } from 'node:child_process';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function run(args) {
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });

    equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

test('process.title starts as the first host argument', () => {
    const output = run(['-e', 'console.log(JSON.stringify([process.title, process.argv0]))']);
    const [title, argv0] = JSON.parse(output);

    equal(title, argv0);
});

test('--title sets the title and is kept in execArgv', () => {
    const code = 'console.log(JSON.stringify([process.title, process.execArgv]))';
    const [joinedTitle, joinedArgv] = JSON.parse(run(['--title=first-title', '-e', code]));
    const [separateTitle, separateArgv] = JSON.parse(run(['--title', 'second-title', '-e', code]));

    equal(joinedTitle, 'first-title');
    equal(joinedArgv[0], '--title=first-title');

    // Node keeps the separate form as two entries. Tuki writes runtime flags as --flag=value.
    equal(separateTitle, 'second-title');
    equal(separateArgv.slice(0, -2).join('='), '--title=second-title');
});

test('assigning process.title converts the value with ToString', () => {
    // Runs in a child so the titles fit in the argument memory of a known command line.
    const code = [
        'const titles = [];',
        'process.title = 12;',
        'titles.push(process.title);',
        "process.title = { toString: () => 'from-to-string', valueOf: () => 'from-value-of' };",
        'titles.push(process.title);',
        "try { process.title = Symbol('title'); } catch (error) { titles.push(error.name); }",
        'titles.push(process.title);',
        'console.log(JSON.stringify(titles));',
    ].join('\n');

    // Node clears the title when the conversion throws.
    equal(run(['-e', code]), '["12","from-to-string","TypeError",""]');
});

test('a new title is truncated to the original argument memory', () => {
    const code = "process.title = 'x'.repeat(100000); console.log(process.title.length)";
    const length = Number(run(['-e', code]));

    // Windows stores the whole console title. Unix keeps it within argv's original size.
    if (process.platform === 'win32') equal(length, 100000);
    else equal(length < code.length + process.execPath.length + 16, true);
});

const psSkip = process.platform === 'win32' ? 'Windows sets the console title' : undefined;

test(
    'ps reports the new title',
    () => {
        const code = [
            "const { execFileSync } = require('node:child_process');",
            "process.title = 'tuki-title-test';",
            "const args = ['-o', 'command=', '-p', String(process.pid)];",
            "console.log(execFileSync('ps', args, { encoding: 'utf8' }).trim());",
        ].join('\n');

        equal(run(['-e', code]), 'tuki-title-test');
    },
    { skip: psSkip },
);
