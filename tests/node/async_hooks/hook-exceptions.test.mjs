import { spawnSync } from 'node:child_process';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function run(source) {
    return spawnSync(process.execPath, ['-e', source], { encoding: 'utf8' });
}

test('before hook exceptions are fatal and cannot be recovered', () => {
    const result = run(`
        const { createHook, AsyncResource } = require('node:async_hooks');
        const resource = new AsyncResource('test');
        createHook({ before() { throw null; } }).enable();
        try {
            resource.runInAsyncScope(() => {});
        } catch (error) {
            console.log('Caught:', error);
        }
        process.exit(43);
    `);

    equal(result.status, 1, result.stderr);
    assert(!result.stdout.includes('Caught:'), result.stdout);
    assert(result.stderr.includes('null'), result.stderr);
});

test('after hook exceptions are fatal', () => {
    const result = run(`
        const { createHook, AsyncResource } = require('node:async_hooks');
        const resource = new AsyncResource('test');
        createHook({ after() { throw new Error('after boom'); } }).enable();
        try {
            resource.runInAsyncScope(() => {});
            console.log('after run');
        } catch (error) {
            console.log('Caught:', error.message);
        }
        process.exit(43);
    `);

    equal(result.status, 1, result.stderr);
    assert(!result.stdout.includes('Caught:'), result.stdout);
    assert(!result.stdout.includes('after run'), result.stdout);
    assert(result.stderr.includes('after boom'), result.stderr);
});

test('init hook exceptions with a throwing toString still exit 1', () => {
    const result = run(`
        const { createHook, AsyncResource } = require('node:async_hooks');
        createHook({
            init() {
                throw { toString() { throw new Error('broken toString'); } };
            },
        }).enable();
        try {
            new AsyncResource('x');
        } catch (error) {
            console.log('Caught');
        }
        process.exit(43);
    `);

    equal(result.status, 1, result.stderr);
    assert(!result.stdout.includes('Caught'), result.stdout);
});

test('uncaughtException listeners do not recover hook exceptions', () => {
    const result = run(`
        const { createHook, AsyncResource } = require('node:async_hooks');
        process.on('uncaughtException', () => {
            console.log('listener');
            process.exit(43);
        });
        const resource = new AsyncResource('test');
        createHook({ before() { throw new Error('hook failed'); } }).enable();
        resource.runInAsyncScope(() => {});
        process.exit(43);
    `);

    equal(result.status, 1, result.stderr);
    assert(!result.stdout.includes('listener'), result.stdout);
    assert(result.stderr.includes('hook failed'), result.stderr);
});
