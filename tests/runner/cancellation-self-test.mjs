import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { execute } from './execute.mjs';

export async function testCancellation() {
    const originalSpawn = childProcess.spawn;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const child = new EventEmitter();
    child.pid = 12345;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => assert.fail('Successful tree cleanup must not kill again');
    const killer = new EventEmitter();
    killer.kill = () => assert.fail('Completed cleanup must not time out');
    let terminations = 0;
    try {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        childProcess.spawn = (command) => {
            if (command === 'fake-flood') {
                setImmediate(() => {
                    const chunk = Buffer.alloc(65536, 120);
                    // Keep sending output while cancellation is pending. The old
                    // implementation spawned a taskkill for every one of these.
                    for (let index = 0; index < 500; index++) {
                        child.stdout.write(chunk);
                        child.stderr.write(chunk);
                    }
                    child.emit('close', 1, null);
                    killer.emit('close', 0);
                });
                return child;
            }
            assert.equal(command, 'taskkill');
            assert.equal(++terminations, 1, 'Only one termination utility per child');
            return killer;
        };
        syncBuiltinESMExports();
        const result = await execute('fake-flood', [], { maxOutput: 8192 });
        assert.equal(result.failure, 'output-limit');
        assert.equal(terminations, 1);
        assert.equal(result.stdout.length + result.stderr.length, 8192);
    } finally {
        childProcess.spawn = originalSpawn;
        syncBuiltinESMExports();
        Object.defineProperty(process, 'platform', platform);
    }
}
