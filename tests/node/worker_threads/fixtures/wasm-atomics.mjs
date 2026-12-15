// Builds a WebAssembly module that imports a shared memory `env.memory` and exports
// functions over its 32-bit words, for tests that share the memory between threads.
//
//   bump(address, count)            adds 1 to the word `count` times, atomically
//   wait(address, expected, timeout) memory.atomic.wait32 with a timeout in nanoseconds
//   notify(address, count)          memory.atomic.notify
//   grow(pages)                     memory.grow

const I32 = 0x7f;
const I64 = 0x7e;

function unsigned(value) {
    const bytes = [];
    do {
        let byte = value & 0x7f;
        value >>>= 7;
        if (value !== 0) byte |= 0x80;
        bytes.push(byte);
    } while (value !== 0);
    return bytes;
}

function name(text) {
    const bytes = [...new TextEncoder().encode(text)];
    return [...unsigned(bytes.length), ...bytes];
}

function vector(items) {
    return [...unsigned(items.length), ...items.flat()];
}

function section(id, contents) {
    return [id, ...unsigned(contents.length), ...contents];
}

// The aligned memarg of a 32-bit atomic access at offset 0.
const word = [0x02, 0x00];

const functions = [
    {
        name: 'bump',
        params: [I32, I32],
        results: [],
        body: [
            [0x02, 0x40], // block
            [0x03, 0x40], // loop
            [0x20, 0x01, 0x45, 0x0d, 0x01], // br_if 1 (count == 0)
            [0x20, 0x00, 0x41, 0x01, 0xfe, 0x1e, ...word, 0x1a], // i32.atomic.rmw.add, drop
            [0x20, 0x01, 0x41, 0x01, 0x6b, 0x21, 0x01], // count -= 1
            [0x0c, 0x00], // br 0
            [0x0b, 0x0b], // end loop, end block
        ],
    },
    {
        name: 'wait',
        params: [I32, I32, I64],
        results: [I32],
        body: [[0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0xfe, 0x01, ...word]],
    },
    {
        name: 'notify',
        params: [I32, I32],
        results: [I32],
        body: [[0x20, 0x00, 0x20, 0x01, 0xfe, 0x00, ...word]],
    },
    {
        name: 'grow',
        params: [I32],
        results: [I32],
        body: [[0x20, 0x00, 0x40, 0x00]],
    },
];

function functionType({ params, results }) {
    return [0x60, ...vector(params), ...vector(results)];
}

function code({ body }) {
    const expression = [0x00, ...body.flat(), 0x0b];
    return [...unsigned(expression.length), ...expression];
}

/** The module, importing a shared memory of `initial` to `maximum` pages. */
export function atomicsModule(initial = 1, maximum = 4) {
    const memoryImport = [
        ...name('env'),
        ...name('memory'),
        0x02, // memory
        0x03, // shared, with a maximum
        ...unsigned(initial),
        ...unsigned(maximum),
    ];
    const exports = functions.map((fn, index) => [...name(fn.name), 0x00, ...unsigned(index)]);
    const bytes = [
        ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
        ...section(1, vector(functions.map(functionType))),
        ...section(2, vector([memoryImport])),
        ...section(3, vector(functions.map((_, index) => unsigned(index)))),
        ...section(7, vector(exports)),
        ...section(10, vector(functions.map(code))),
    ];
    return new WebAssembly.Module(new Uint8Array(bytes));
}
