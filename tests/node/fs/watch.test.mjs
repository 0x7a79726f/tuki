import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

function temporaryDirectory() {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-watch-')));
}

// Platform watchers can deliver unrelated events first, such as the creation of the
// temporary directory itself, so wait for the one the test caused.
function waitForChange(watcher, predicate) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for a change')), 10000);

        watcher.on('change', (eventType, filename) => {
            if (predicate(eventType, filename)) {
                clearTimeout(timer);
                resolve({ eventType, filename });
            }
        });
    });
}

// Give the platform watcher time to start before changing files.
function settle() {
    return new Promise((resolve) => setTimeout(resolve, 200));
}

test('fs.watch reports entries created in a directory', async () => {
    const root = temporaryDirectory();
    const watcher = fs.watch(root);

    try {
        const change = waitForChange(watcher, (_, filename) => filename === 'created.txt');
        await settle();
        fs.writeFileSync(path.join(root, 'created.txt'), 'data');

        equal((await change).eventType, 'rename');
    } finally {
        watcher.close();
        fs.rmSync(root, { recursive: true });
    }
});

test('fs.watch on a file reports its basename', async () => {
    const root = temporaryDirectory();
    const file = path.join(root, 'watched.txt');
    fs.writeFileSync(file, 'one');

    const watcher = fs.watch(file, { encoding: 'buffer' });

    try {
        const change = waitForChange(watcher, (_, filename) =>
            filename.equals(Buffer.from('watched.txt')),
        );
        await settle();
        fs.writeFileSync(file, 'two');

        assert((await change).filename instanceof Buffer);
    } finally {
        watcher.close();
        fs.rmSync(root, { recursive: true });
    }
});

test('recursive fs.watch reports nested paths and ignore filters them', async () => {
    const root = temporaryDirectory();
    fs.mkdirSync(path.join(root, 'nested'));

    const seen = [];
    const watcher = fs.watch(root, {
        recursive: true,
        ignore: ['*.log', /skip/],
    });
    watcher.on('change', (_, filename) => seen.push(filename));

    try {
        const expected = path.join('nested', 'kept.txt');
        const change = waitForChange(watcher, (_, filename) => filename === expected);
        await settle();
        fs.writeFileSync(path.join(root, 'nested', 'ignored.log'), '');
        fs.writeFileSync(path.join(root, 'skip.txt'), '');
        fs.writeFileSync(path.join(root, 'nested', 'kept.txt'), '');

        await change;
        assert(!seen.some((filename) => filename.endsWith('.log') || filename.includes('skip')));
    } finally {
        watcher.close();
        fs.rmSync(root, { recursive: true });
    }
});

test('fs.watch close emits close once and ref/unref return the watcher', async () => {
    const root = temporaryDirectory();
    const watcher = fs.watch(root);
    let closes = 0;
    watcher.on('close', () => closes++);

    equal(watcher.unref(), watcher);
    equal(watcher.ref(), watcher);

    watcher.close();
    watcher.close();
    await new Promise((resolve) => setImmediate(resolve));

    equal(closes, 1);
    fs.rmSync(root, { recursive: true });
});

test('an aborted signal closes the watcher', async () => {
    const root = temporaryDirectory();
    const watcher = fs.watch(root, { signal: AbortSignal.abort() });

    await new Promise((resolve) => watcher.once('close', resolve));
    fs.rmSync(root, { recursive: true });
});

test('fs.watch reports missing paths and invalid options like Node', () => {
    const missing = path.join(os.tmpdir(), 'tuki-watch-missing', 'entry');

    assertThrows(() => fs.watch(missing), {
        code: 'ENOENT',
        syscall: 'watch',
        path: missing,
        filename: missing,
        message: `ENOENT: no such file or directory, watch '${missing}'`,
    });
    assertThrows(() => fs.watch('.', { ignore: 5 }), {
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The "options.ignore" property must be one of type string or function or an instance of RegExp. Received type number (5)',
    });
    assertThrows(() => fs.watch('.', { ignore: ['a', ''] }), {
        code: 'ERR_INVALID_ARG_VALUE',
        message: "The property 'options.ignore[1]' must be a non-empty string. Received ''",
    });
    assertThrows(() => fs.watch('.', { signal: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('fs.promises.watch yields events until its signal aborts', async () => {
    const root = temporaryDirectory();
    const controller = new AbortController();
    const iterator = fsp.watch(root, { signal: controller.signal });

    try {
        const next = iterator.next();
        await settle();
        fs.writeFileSync(path.join(root, 'promised.txt'), '');

        let result = await next;

        while (result.value.filename !== 'promised.txt') {
            result = await iterator.next();
        }

        equal(Object.getPrototypeOf(result.value), null);
        controller.abort();
        await assertRejects(() => iterator.next(), {
            name: 'AbortError',
            code: 'ABORT_ERR',
        });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('fs.promises.watch validates its queue options', async () => {
    await assertRejects(() => fsp.watch('.', { maxQueue: 'x' }).next(), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
    await assertRejects(() => fsp.watch('.', { overflow: 'throw' }).next(), {
        code: 'ERR_INVALID_ARG_VALUE',
        message:
            "The property 'options.overflow' must be one of: 'ignore', 'error'. Received 'throw'",
    });
});

test('fs.watchFile polls stat changes and reports missing files as zeroed stats', async () => {
    const root = temporaryDirectory();
    const file = path.join(root, 'polled.txt');
    const changes = [];
    let notify;

    const listener = (current, previous) => {
        changes.push([current.size, previous.size, current.mtimeMs === 0]);
        notify?.();
    };
    const nextChange = () => new Promise((resolve) => (notify = resolve));

    const watcher = fs.watchFile(file, { interval: 20 }, listener);

    try {
        // Watching the same path again shares the watcher.
        equal(
            fs.watchFile(file, () => {}),
            watcher,
        );

        await nextChange();
        fs.writeFileSync(file, 'abc');
        await nextChange();
        fs.unlinkSync(file);
        await nextChange();

        assert(changes.length >= 3);
        // A file missing from the start, then created, then removed.
        equal(
            JSON.stringify(changes.slice(0, 3)),
            JSON.stringify([
                [0, 0, true],
                [3, 0, false],
                [0, 3, true],
            ]),
        );
    } finally {
        const stopped = new Promise((resolve) => watcher.once('stop', resolve));
        fs.unwatchFile(file);
        await stopped;
        fs.rmSync(root, { recursive: true });
    }
});

test('fs.watchFile validates its listener and interval', () => {
    assertThrows(() => fs.watchFile('missing'), {
        code: 'ERR_INVALID_ARG_TYPE',
        message: 'The "listener" argument must be of type function. Received undefined',
    });
    assertThrows(() => fs.watchFile('missing', { interval: 'x' }, () => {}), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('non-persistent watchers do not keep the process alive', () => {
    const root = temporaryDirectory();
    const fixture = fileURLToPath(new URL('./fixtures/watch-unref.mjs', import.meta.url));

    const result = spawnSync(process.execPath, [fixture, root], {
        timeout: 10000,
    });

    equal(result.status, 0);
    fs.rmSync(root, { recursive: true });
});
