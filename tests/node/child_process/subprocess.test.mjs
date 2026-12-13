import { spawn, spawnSync, fork, execFile } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('piped stdin reaches EOF and output drains before close', async () => {
    const child = spawn(process.execPath, [
        fileURLToPath(new URL('./fixtures/echo.mjs', import.meta.url)),
    ]);
    const closed = once(child, 'close');
    const stdout = text(child.stdout);
    const stderr = text(child.stderr);
    child.stdin.end('hello');
    equal((await closed)[0], 0);
    equal(await stdout, 'HELLO');
    equal(await stderr, 'diagnostic');
});

test('failed spawn reports error then close without exit', async () => {
    const child = spawn('tuki-fixture-missing-executable-5289');
    const events = [];
    const closed = new Promise((resolve) => child.on('close', resolve));
    child.on('error', (error) => {
        events.push(error.code);
    });
    child.on('exit', () => {
        events.push('exit');
    });
    child.on('close', () => {
        events.push('close');
    });
    await closed;
    equal(events.join(','), 'ENOENT,close');
});

test('execFile respects maxBuffer and promisify returns both outputs', async () => {
    const execute = promisify(execFile);
    const result = await execute(process.execPath, [
        '-e',
        `
        process.stdout.write('out');
        process.stderr.write('err');
    `,
    ]);
    equal(result.stdout, 'out');
    equal(result.stderr, 'err');
    const error = await execute(process.execPath, ['-e', "process.stdout.write('123456789')"], {
        maxBuffer: 4,
    }).then(
        () => undefined,
        (failure) => failure,
    );
    equal(error.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
    equal(error.stdout, '1234');
});

test('fork preserves message ordering and flushes before disconnect', async () => {
    const child = fork(new URL('./fixtures/ipc.mjs', import.meta.url), [], { silent: true });
    const events = [];
    const closed = once(child, 'close');
    child.on('message', (value) => events.push(value));
    child.on('disconnect', () => events.push('disconnect'));
    const stderr = text(child.stderr);
    child.send('first');
    child.send({ value: 2 });
    child.send('last');
    equal((await closed)[0], 0);
    equal(await stderr, '');
    equal(JSON.stringify(events), JSON.stringify(['first', { value: 2 }, 'last', 'disconnect']));
    equal(child.connected, false);
});
