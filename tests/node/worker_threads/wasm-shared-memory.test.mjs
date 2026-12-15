import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { test } from '../../harness/mod.mjs';
import { atomicsModule } from './fixtures/wasm-atomics.mjs';

// The tests listen for a worker's exit before awaiting its message, because Node can
// deliver the last message and emit exit in the same callback.

function sharedMemory() {
    return new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
}

// A worker that instantiates the module it receives over the memory it receives, runs
// `script` with `exports`, `memory` and `parentPort` in scope, and reports its result.
function wasmWorker(script, workerData) {
    return new Worker(
        `
        import { parentPort, workerData } from 'node:worker_threads';
        const { module, memory } = workerData;
        const { exports } = new WebAssembly.Instance(module, { env: { memory } });
        const result = await (async () => { ${script} })();
        parentPort.postMessage(result);
        `,
        { eval: true, type: 'module', workerData },
    );
}

test('a shared Memory and a Module can be sent to a worker', async () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const worker = wasmWorker(
        `
        new Int32Array(memory.buffer)[1] = 5;
        return {
            isModule: module instanceof WebAssembly.Module,
            isMemory: memory instanceof WebAssembly.Memory,
            shared: memory.buffer instanceof SharedArrayBuffer,
            frozen: Object.isFrozen(memory.buffer),
            exports: WebAssembly.Module.exports(module).map((entry) => entry.name),
        };
        `,
        { module, memory },
    );
    const exited = once(worker, 'exit');
    const [result] = await once(worker, 'message');

    assert.deepEqual(result, {
        isModule: true,
        isMemory: true,
        shared: true,
        frozen: true,
        exports: ['bump', 'wait', 'notify', 'grow'],
    });
    assert.equal(new Int32Array(memory.buffer)[1], 5);
    await exited;
});

test('atomic instructions on two threads update one shared word', async () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const { exports } = new WebAssembly.Instance(module, { env: { memory } });
    const worker = wasmWorker('exports.bump(0, 200000); return true;', { module, memory });
    const exited = once(worker, 'exit');

    exports.bump(0, 200000);
    await once(worker, 'message');

    assert.equal(Atomics.load(new Int32Array(memory.buffer), 0), 400000);
    await exited;
});

test('memory.atomic.wait in a worker wakes on Atomics.notify from JavaScript', async () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const words = new Int32Array(memory.buffer);
    const worker = wasmWorker(
        `
        Atomics.store(new Int32Array(memory.buffer), 2, 1);
        return exports.wait(4, 0, -1n);
        `,
        { module, memory },
    );
    const exited = once(worker, 'exit');

    // Notify only once the worker is about to wait, then until it has been woken.
    while (Atomics.load(words, 2) !== 1) await new Promise((resolve) => setTimeout(resolve, 1));
    const woken = once(worker, 'message');
    let notified = 0;
    while (notified === 0) {
        notified = Atomics.notify(words, 1, 1);
        if (notified === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    }

    assert.deepEqual(await woken, [0]);
    await exited;
});

test('memory.atomic.wait times out on the main thread', () => {
    const memory = sharedMemory();
    const { exports } = new WebAssembly.Instance(atomicsModule(), { env: { memory } });

    // 0 means woken, 1 not equal, and 2 timed out.
    assert.equal(exports.wait(0, 1, 1000n), 1);
    assert.equal(exports.wait(0, 0, 1_000_000n), 2);
    assert.equal(exports.notify(0, 1), 0);
});

test('a memory that a worker grows has a longer buffer on the main thread', async () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const before = memory.buffer;
    const worker = wasmWorker('return exports.grow(2);', { module, memory });
    const exited = once(worker, 'exit');

    assert.deepEqual(await once(worker, 'message'), [1]);
    assert.equal(before.byteLength, 65536);
    assert.equal(memory.buffer.byteLength, 3 * 65536);
    assert.notEqual(memory.buffer, before);
    await exited;
});

test('terminating a worker interrupts memory.atomic.wait', async () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const words = new Int32Array(memory.buffer);
    const worker = wasmWorker(
        `
        Atomics.store(new Int32Array(memory.buffer), 3, 1);
        exports.wait(16, 0, -1n);
        `,
        { module, memory },
    );

    while (Atomics.load(words, 3) !== 1) await new Promise((resolve) => setTimeout(resolve, 1));

    assert.equal(await worker.terminate(), 1);
});

test('memory buffers sent to a worker share the memory', async () => {
    const memory = sharedMemory();
    const worker = new Worker(
        `
        const { parentPort, workerData } = require('node:worker_threads');
        new Uint8Array(workerData.buffer)[8] = 42;
        parentPort.postMessage([workerData.buffer.byteLength, Object.isFrozen(workerData.buffer)]);
        `,
        { eval: true, workerData: { buffer: memory.buffer } },
    );
    const exited = once(worker, 'exit');

    assert.deepEqual(await once(worker, 'message'), [[65536, false]]);
    assert.equal(new Uint8Array(memory.buffer)[8], 42);
    await exited;
});

test('WebAssembly objects that are not shared cannot be cloned', () => {
    const module = atomicsModule();
    const memory = sharedMemory();
    const instance = new WebAssembly.Instance(module, { env: { memory } });
    const cases = [
        [new WebAssembly.Memory({ initial: 1 }), '#<Memory> could not be cloned.'],
        [instance, '#<Instance> could not be cloned.'],
        [new WebAssembly.Global({ value: 'i32' }, 1), '#<Global> could not be cloned.'],
        [
            new WebAssembly.Table({ element: 'anyfunc', initial: 1 }),
            '#<Table> could not be cloned.',
        ],
    ];

    for (const [value, message] of cases) {
        assert.throws(() => structuredClone(value), { name: 'DataCloneError', message });
    }

    assert.ok(structuredClone(module) instanceof WebAssembly.Module);
    assert.ok(structuredClone(memory) instanceof WebAssembly.Memory);
});
