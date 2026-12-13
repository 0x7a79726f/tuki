const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const isWindows = process.platform === 'win32';

const command = isWindows ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';

const args = isWindows ? ['/d', '/c', 'exit', '0'] : ['-c', 'exit 0'];

const iterations = 100;
const start = performance.now();

for (let i = 0; i < iterations; i++) {
    const result = spawnSync(command, args, {
        stdio: 'ignore',
        windowsHide: true,
    });

    if (result.error) {
        throw result.error;
    }

    if (result.status !== 0) {
        throw new Error(`Child ${i} failed: status=${result.status}, signal=${result.signal}`);
    }
}

const elapsed = performance.now() - start;

console.log(`Spawned: ${iterations} processes`);
console.log(`Total: ${elapsed.toFixed(2)} ms`);
console.log(`Per spawn: ${(elapsed / iterations).toFixed(3)} ms`);
