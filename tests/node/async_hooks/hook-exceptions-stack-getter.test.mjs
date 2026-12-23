// META: {"runtimes":["tuki"]}
import { spawnSync } from 'node:child_process';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('hook exceptions with a throwing stack getter still exit 1', () => {
    const result = spawnSync(
        process.execPath,
        [
            '-e',
            `
            const { createHook, AsyncResource } = require('node:async_hooks');
            const resource = new AsyncResource('test');
            createHook({
                before() {
                    throw { get stack() { throw new Error('broken getter'); } };
                },
            }).enable();
            try {
                resource.runInAsyncScope(() => {});
            } catch (error) {
                console.log('Caught:', error && error.message);
            }
            process.exit(43);
            `,
        ],
        { encoding: 'utf8' },
    );

    equal(result.status, 1, result.stderr);
    assert(!result.stdout.includes('Caught:'), result.stdout);
});
