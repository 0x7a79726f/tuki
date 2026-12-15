import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WASI } from 'node:wasi';

import { test } from '../../harness/mod.mjs';
import { closeModule, commandModule, reactorModule } from './fixtures/modules.mjs';

const ESUCCESS = 0;
const EBADF = 8;
const EINVAL = 28;
const ENOTCAPABLE = 76;
const EOVERFLOW = 61;
const RIGHT_FD_WRITE = 1n << 6n;

function temporaryDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-wasi-'));
}

// A WASI whose imports work on `memory` without a WebAssembly instance, so the tests
// can call the syscalls directly.
function started(options = {}, memory = new WebAssembly.Memory({ initial: 1 })) {
    const wasi = new WASI({ version: 'preview1', ...options });
    wasi.initialize({ exports: { memory } });

    return { wasi, memory, imports: wasi.wasiImport };
}

// The output a WASI with the given stdout file descriptor writes, read back after `run`.
function captureStdout(run) {
    const directory = temporaryDirectory();
    const file = path.join(directory, 'stdout');
    const fd = fs.openSync(file, 'w+');

    try {
        run(fd);
        return fs.readFileSync(file, 'utf8');
    } finally {
        fs.closeSync(fd);
        fs.rmSync(directory, { recursive: true });
    }
}

function writeIovec(memory, address, buffer, length) {
    const view = new DataView(memory.buffer);
    view.setUint32(address, buffer, true);
    view.setUint32(address + 4, length, true);
}

test('getImportObject() uses the binding name of the version', () => {
    const preview1 = new WASI({ version: 'preview1' });
    const unstable = new WASI({ version: 'unstable' });

    assert.deepEqual(Object.keys(preview1.getImportObject()), ['wasi_snapshot_preview1']);
    assert.deepEqual(Object.keys(unstable.getImportObject()), ['wasi_unstable']);
    assert.equal(preview1.getImportObject().wasi_snapshot_preview1, preview1.wasiImport);
});

test('wasiImport has every preview 1 function with its argument count', () => {
    const { wasiImport } = new WASI({ version: 'preview1' });

    assert.equal(Object.keys(wasiImport).length, 46);
    assert.equal(wasiImport.fd_write.length, 4);
    assert.equal(wasiImport.path_open.length, 9);
    assert.equal(wasiImport.sched_yield.length, 0);
    assert.equal('_setMemory' in wasiImport, false);
});

test('syscalls throw before a memory is set', () => {
    const { wasiImport } = new WASI({ version: 'preview1' });

    assert.throws(() => wasiImport.sched_yield(), {
        code: 'ERR_WASI_NOT_STARTED',
        message: 'wasi.start() has not been called',
    });
});

test('syscalls return EINVAL for the wrong number or types of arguments', () => {
    const { imports } = started();

    assert.equal(imports.fd_close(), EINVAL);
    assert.equal(imports.fd_close(1, 2), EINVAL);
    assert.equal(imports.fd_close('1'), EINVAL);
    assert.equal(imports.fd_close(1.5), EINVAL);
    assert.equal(imports.fd_seek(0, 0, 0, 0), EINVAL);
    assert.equal(imports.fd_filestat_set_size(99, 0n), EBADF);
});

test('i32 arguments from WebAssembly are taken as unsigned', () => {
    const wasi = new WASI({ version: 'preview1' });
    const instance = new WebAssembly.Instance(closeModule(), wasi.getImportObject());
    wasi.finalizeBindings(instance, { memory: new WebAssembly.Memory({ initial: 1 }) });

    // -1 is fd 4294967295, which is not open.
    assert.equal(instance.exports.close(-1), EBADF);
});

test('fd_write() writes to the stdout descriptor', () => {
    const output = captureStdout((fd) => {
        const { imports, memory } = started({ stdout: fd });
        new Uint8Array(memory.buffer).set(new TextEncoder().encode('one two'), 64);
        writeIovec(memory, 0, 64, 4);
        writeIovec(memory, 8, 68, 3);

        assert.equal(imports.fd_write(1, 0, 2, 32), ESUCCESS);
        assert.equal(new DataView(memory.buffer).getUint32(32, true), 7);
    });

    assert.equal(output, 'one two');
});

test('pointers outside the memory return EOVERFLOW', () => {
    const { imports, memory } = started();
    const end = memory.buffer.byteLength;

    assert.equal(imports.fd_write(1, end - 4, 1, 0), EOVERFLOW);
    assert.equal(imports.args_sizes_get(end, 0), EOVERFLOW);
    assert.equal(imports.random_get(end - 8, 16), EOVERFLOW);

    // An iovec that is in bounds but points past the end.
    writeIovec(memory, 0, end - 2, 4);
    assert.equal(imports.fd_write(1, 0, 1, 16), EOVERFLOW);
});

test('syscalls see the memory after it grows', () => {
    const { imports, memory } = started();
    const end = memory.buffer.byteLength;

    assert.equal(imports.random_get(end, 16), EOVERFLOW);
    memory.grow(1);
    assert.equal(imports.random_get(end, 16), ESUCCESS);
});

test('a shared memory can be used', () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
    const { imports } = started({}, memory);

    assert.equal(imports.random_get(0, 64), ESUCCESS);
    assert.equal(
        new Uint8Array(memory.buffer, 0, 64).some((byte) => byte !== 0),
        true,
    );
});

test('rights removed with fd_fdstat_set_rights() are enforced', () => {
    captureStdout((fd) => {
        const { imports, memory } = started({ stdout: fd });
        const view = new DataView(memory.buffer);

        assert.equal(imports.fd_fdstat_get(1, 0), ESUCCESS);
        const base = view.getBigUint64(8, true);
        const inheriting = view.getBigUint64(16, true);
        assert.equal(base & RIGHT_FD_WRITE, RIGHT_FD_WRITE);

        assert.equal(imports.fd_fdstat_set_rights(1, base & ~RIGHT_FD_WRITE, inheriting), 0);
        writeIovec(memory, 32, 64, 1);
        assert.equal(imports.fd_write(1, 32, 1, 48), ENOTCAPABLE);

        // Rights cannot be added back.
        assert.equal(imports.fd_fdstat_set_rights(1, base, inheriting), ENOTCAPABLE);
    });
});

test('args and environ are NUL-terminated strings', () => {
    const { imports, memory } = started({
        args: ['main', 'a b'],
        env: { HOME: '/home', SKIPPED: undefined },
    });
    const view = new DataView(memory.buffer);
    const decoder = new TextDecoder();

    assert.equal(imports.args_sizes_get(0, 4), ESUCCESS);
    assert.deepEqual([view.getUint32(0, true), view.getUint32(4, true)], [2, 9]);
    assert.equal(imports.args_get(16, 64), ESUCCESS);
    assert.equal(view.getUint32(20, true), 69);
    assert.equal(decoder.decode(new Uint8Array(memory.buffer, 64, 9)), 'main\0a b\0');

    assert.equal(imports.environ_sizes_get(0, 4), ESUCCESS);
    assert.deepEqual([view.getUint32(0, true), view.getUint32(4, true)], [1, 11]);
});

test('preopened directories are sandboxed', () => {
    const directory = temporaryDirectory();
    fs.writeFileSync(path.join(directory, 'file.txt'), 'contents');

    try {
        const { imports, memory } = started({ preopens: { '/sandbox': directory } });
        const bytes = new Uint8Array(memory.buffer);
        const view = new DataView(memory.buffer);
        const encoder = new TextEncoder();

        assert.equal(imports.fd_prestat_get(3, 0), ESUCCESS);
        assert.equal(view.getUint32(4, true), '/sandbox'.length);

        bytes.set(encoder.encode('file.txt'), 100);
        assert.equal(imports.path_open(3, 0, 100, 8, 0, 2n, 0n, 0, 0), ESUCCESS);
        const fd = view.getUint32(0, true);

        writeIovec(memory, 16, 200, 64);
        assert.equal(imports.fd_read(fd, 16, 1, 24), ESUCCESS);
        assert.equal(view.getUint32(24, true), 8);
        assert.equal(new TextDecoder().decode(bytes.subarray(200, 208)), 'contents');
        assert.equal(imports.fd_close(fd), ESUCCESS);

        bytes.set(encoder.encode('../escape'), 100);
        assert.equal(imports.path_open(3, 0, 100, 9, 0, 2n, 0n, 0, 0), ENOTCAPABLE);
    } finally {
        fs.rmSync(directory, { recursive: true });
    }
});

test('a missing preopen fails like uvwasi_init()', () => {
    assert.throws(
        () => new WASI({ version: 'preview1', preopens: { '/sandbox': '/no/such/directory' } }),
        { code: 'UVWASI_ENOENT', errno: 44, syscall: 'uvwasi_init' },
    );
});

test('start() runs a command and returns its exit code', () => {
    const output = captureStdout((fd) => {
        const wasi = new WASI({ version: 'preview1', stdout: fd });
        const instance = new WebAssembly.Instance(commandModule(7), wasi.getImportObject());

        assert.equal(wasi.start(instance), 7);
        assert.throws(() => wasi.start(instance), { code: 'ERR_WASI_ALREADY_STARTED' });
    });

    assert.equal(output, 'hello\n');
});

test('initialize() runs a reactor with an imported memory', () => {
    const output = captureStdout((fd) => {
        const wasi = new WASI({ version: 'preview1', stdout: fd });
        const memory = new WebAssembly.Memory({ initial: 1 });
        const instance = new WebAssembly.Instance(reactorModule(), {
            ...wasi.getImportObject(),
            env: { memory },
        });

        assert.throws(() => wasi.initialize(instance), {
            code: 'ERR_INVALID_ARG_TYPE',
            message: /"instance\.exports\.memory" property must be a WebAssembly\.Memory/,
        });
    });
    assert.equal(output, '');

    const imported = captureStdout((fd) => {
        const wasi = new WASI({ version: 'preview1', stdout: fd });
        const memory = new WebAssembly.Memory({ initial: 1 });
        const instance = new WebAssembly.Instance(reactorModule(), {
            ...wasi.getImportObject(),
            env: { memory },
        });

        wasi.finalizeBindings(instance, { memory });
        instance.exports._initialize();
    });
    assert.equal(imported, 'hello\n');
});

test('proc_exit() without returnOnExit ends the process', () => {
    const directory = temporaryDirectory();
    const script = path.join(directory, 'exit.mjs');
    const fixture = new URL('./fixtures/modules.mjs', import.meta.url).href;
    fs.writeFileSync(
        script,
        `
        import { WASI } from 'node:wasi';
        import { commandModule } from ${JSON.stringify(fixture)};
        const wasi = new WASI({ version: 'preview1', returnOnExit: false });
        wasi.start(new WebAssembly.Instance(commandModule(9), wasi.getImportObject()));
        console.log('not reached');
        `,
    );

    try {
        const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

        assert.equal(result.status, 9);
        assert.equal(result.stdout, 'hello\n');
    } finally {
        fs.rmSync(directory, { recursive: true });
    }
});
