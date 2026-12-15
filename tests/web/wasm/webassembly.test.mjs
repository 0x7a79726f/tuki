import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

// wasm32 C fixture compiled with clang -O2 -nostdlib --no-entry --export-memory.
// It exports arithmetic, loads/stores, memory.grow, a host callback, and a trap.
// The memory is initially two pages and has a four-page maximum.
const binary = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 25, 5, 96, 1, 127, 1, 127, 96, 2, 127, 127, 1, 127, 96, 2, 127,
    127, 0, 96, 1, 126, 1, 126, 96, 0, 0, 2, 16, 1, 3, 101, 110, 118, 8, 99, 97, 108, 108, 98, 97,
    99, 107, 0, 0, 3, 8, 7, 1, 0, 2, 0, 0, 3, 4, 4, 5, 1, 112, 1, 1, 1, 5, 4, 1, 1, 2, 4, 6, 8, 1,
    127, 1, 65, 128, 136, 4, 11, 7, 65, 8, 6, 109, 101, 109, 111, 114, 121, 2, 0, 3, 97, 100, 100,
    0, 1, 4, 108, 111, 97, 100, 0, 2, 5, 115, 116, 111, 114, 101, 0, 3, 4, 103, 114, 111, 119, 0, 4,
    8, 99, 97, 108, 108, 72, 111, 115, 116, 0, 5, 6, 105, 54, 52, 97, 100, 100, 0, 6, 4, 116, 114,
    97, 112, 0, 7, 10, 57, 7, 7, 0, 32, 1, 32, 0, 106, 11, 7, 0, 32, 0, 45, 0, 0, 11, 9, 0, 32, 0,
    32, 1, 58, 0, 0, 11, 6, 0, 32, 0, 64, 0, 11, 10, 0, 32, 0, 16, 128, 128, 128, 128, 0, 11, 7, 0,
    32, 0, 66, 1, 124, 11, 3, 0, 0, 11,
]);

function thrown(fn, type) {
    let error;
    try {
        fn();
    } catch (caught) {
        error = caught;
    }
    assert(error instanceof type);
}

async function rejected(promise, type) {
    let error;
    try {
        await promise;
    } catch (caught) {
        error = caught;
    }
    assert(error instanceof type);
}

test('WebAssembly module validation, compilation and reflection', async () => {
    equal(WebAssembly.validate(binary), true);
    equal(WebAssembly.validate(new Uint8Array([0, 1, 2])), false);
    const padded = new Uint8Array(binary.length + 2);
    padded.set(binary, 1);
    const view = padded.subarray(1, binary.length + 1);
    const pending = WebAssembly.compile(view);
    padded.fill(0);
    const module = await pending;
    assert(module instanceof WebAssembly.Module);
    equal(WebAssembly.Module.imports(module)[0].module, 'env');
    equal(WebAssembly.Module.imports(module)[0].name, 'callback');
    equal(WebAssembly.Module.imports(module)[0].kind, 'function');
    equal(WebAssembly.Module.exports(module).find((e) => e.name === 'memory').kind, 'memory');
    equal(WebAssembly.Module.customSections(module, 'missing').length, 0);
    const withSection = new Uint8Array(binary.length + 7);
    withSection.set(binary);
    withSection.set([0, 5, 1, 120, 1, 2, 3], binary.length);
    const sections = WebAssembly.Module.customSections(new WebAssembly.Module(withSection), 'x');
    equal(sections.length, 1);
    equal(new Uint8Array(sections[0]).join(','), '1,2,3');
    thrown(() => new WebAssembly.Module(new Uint8Array(0)), WebAssembly.CompileError);
    await rejected(WebAssembly.compile(new Uint8Array(0)), WebAssembly.CompileError);
    await rejected(WebAssembly.compile('not bytes'), TypeError);
    thrown(() => WebAssembly.Module.imports({}), TypeError);
});

test('numeric exports, imported callbacks, traps and instance identity', async () => {
    const marker = { message: 'host failure' };
    const { module, instance } = await WebAssembly.instantiate(binary, {
        env: {
            callback(value) {
                if (value === 0) throw marker;
                return value * 2;
            },
        },
    });
    assert(module instanceof WebAssembly.Module);
    assert(instance instanceof WebAssembly.Instance);
    equal(Object.getPrototypeOf(instance.exports), null);
    equal(Object.isFrozen(instance.exports), true);
    equal(instance.exports, instance.exports);
    const { add, i64add, callHost, trap } = instance.exports;
    equal(add.length, 2);
    equal(add(10, 32), 42);
    equal(add(0xffffffff, 2), 1);
    equal(i64add(0x7fffffffffffffffn), -0x8000000000000000n);
    thrown(() => i64add(1), TypeError);
    equal(callHost(21), 42);
    let caught;
    try {
        callHost(0);
    } catch (error) {
        caught = error;
    }
    equal(caught, marker);
    equal(callHost(3), 6);
    thrown(() => trap(), WebAssembly.RuntimeError);
    await rejected(
        WebAssembly.instantiate(module, { env: { callback: 1 } }),
        WebAssembly.LinkError,
    );
    const second = await WebAssembly.instantiate(module, { env: { callback: (x) => x + 1 } });
    assert(second instanceof WebAssembly.Instance);
    equal(second.exports.callHost(21), 22);
});

test('imported callbacks can call back into WebAssembly', async () => {
    let exports;
    const { instance } = await WebAssembly.instantiate(binary, {
        env: {
            callback(value) {
                if (value === 0) throw new Error('inner failure');
                // Recurse through the host, then use memory and another export.
                const inner = value > 1 ? exports.callHost(value - 1) : 0;
                exports.store(0, value);
                return exports.add(inner, exports.load(0));
            },
        },
    });
    exports = instance.exports;

    equal(exports.callHost(4), 10);

    // A trap in a nested call reaches the callback, which can catch it.
    let caught;
    try {
        exports.callHost(0);
    } catch (error) {
        caught = error;
    }
    equal(caught.message, 'inner failure');
    equal(exports.callHost(2), 3);
});

test('linear memory is visible to both JS and WebAssembly and grows without copies', async () => {
    let instance;
    const result = await WebAssembly.instantiate(binary, {
        env: {
            callback(offset) {
                // Host functions are allowed to read the buffer of a running module.
                return new Uint8Array(instance.exports.memory.buffer)[offset];
            },
        },
    });
    instance = result.instance;
    const { memory, load, store, grow, callHost } = instance.exports;
    assert(memory instanceof WebAssembly.Memory);
    const initial = memory.buffer;
    const view = new Uint8Array(initial);
    equal(initial.byteLength, 131072);
    equal(memory.buffer, initial);
    view[1024] = 123;
    equal(load(1024), 123);
    store(1025, 77);
    equal(view[1025], 77);
    equal(callHost(1024), 123);
    equal(grow(1), 2);
    equal(initial.byteLength, 0);
    equal(view.byteLength, 0);
    const grown = memory.buffer;
    equal(grown.byteLength, 196608);
    equal(new Uint8Array(grown)[1024], 123);
    equal(memory.grow(1), 3);
    equal(grown.byteLength, 0);
    equal(memory.buffer.byteLength, 262144);
    equal(grow(1), -1);
    thrown(() => memory.grow(1), RangeError);
    thrown(() => load(262144), WebAssembly.RuntimeError);
    const stable = memory.buffer;
    equal(memory.grow(0), 4);
    equal(stable.byteLength, 0);
});

test('standalone memories, numeric globals and function tables', async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
    const first = memory.buffer;
    new Uint8Array(first)[0] = 255;
    equal(memory.grow(1), 1);
    equal(first.byteLength, 0);
    equal(new Uint8Array(memory.buffer)[0], 255);
    thrown(() => memory.grow(1), RangeError);
    const global = new WebAssembly.Global({ value: 'i64', mutable: true }, 3n);
    equal(global.valueOf(), 3n);
    global.value = 9n;
    equal(global.value, 9n);
    thrown(() => (global.value = 9), TypeError);
    const fixed = new WebAssembly.Global({ value: 'i32' }, 5);
    thrown(() => (fixed.value = 6), TypeError);

    const { instance } = await WebAssembly.instantiate(binary, { env: { callback: (x) => x } });
    const table = new WebAssembly.Table({ element: 'anyfunc', initial: 1, maximum: 3 });
    equal(table.get(0), null);
    table.set(0, instance.exports.add);
    equal(table.get(0), instance.exports.add);
    equal(table.get(0)(6, 7), 13);
    equal(table.grow(2, instance.exports.add), 1);
    equal(table.length, 3);
    equal(table.get(2), instance.exports.add);
    thrown(() => table.get(3), RangeError);
    thrown(() => table.grow(1), RangeError);
    thrown(() => table.set(0, () => {}), TypeError);
});
