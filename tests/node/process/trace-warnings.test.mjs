import { spawnSync } from 'node:child_process';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('--trace-warnings prints the warning line before its stack frames', () => {
    const result = spawnSync(
        process.execPath,
        ['--trace-warnings', '-e', "process.emitWarning('hello', 'Warning', 'CODE1')"],
        { encoding: 'utf8' },
    );
    const lines = result.stderr.split('\n');

    equal(result.status, 0);
    assert(/^\((node|tuki):\d+\) \[CODE1\] Warning: hello$/.test(lines[0]), lines[0]);
    assert(lines[1].startsWith('    at '), lines[1]);
});
