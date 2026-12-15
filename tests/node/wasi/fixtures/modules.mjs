// Small hand-assembled WASI modules, so the tests do not depend on a WebAssembly
// toolchain. Both write "hello\n" to fd 1 with fd_write(): the iovec is at address 0 and
// the text at address 16.

const I32 = 0x7f;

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

function functionType(params, results) {
    return [0x60, ...vector(params), ...vector(results)];
}

function code(body) {
    const expression = [0x00, ...body, 0x0b];
    return [...unsigned(expression.length), ...expression];
}

const types = [
    functionType([I32, I32, I32, I32], [I32]), // fd_write
    functionType([I32], []), // proc_exit
    functionType([], []), // _start and _initialize
];

const text = [...new TextEncoder().encode('hello\n')];
const data = [16, 0, 0, 0, text.length, 0, 0, 0, ...new Array(8).fill(0), ...text];
const dataSection = section(11, vector([[0x00, 0x41, 0x00, 0x0b, ...vector(data)]]));

// fd_write(1, iovs = 0, iovs_len = 1, nwritten = 8), dropping the errno.
const writeHello = [0x41, 0x01, 0x41, 0x00, 0x41, 0x01, 0x41, 0x08, 0x10, 0x00, 0x1a];

function functionImport(field, type) {
    return [...name('wasi_snapshot_preview1'), ...name(field), 0x00, type];
}

function moduleOf(bytes) {
    return new WebAssembly.Module(
        new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...bytes]),
    );
}

/** A command that exports its memory, writes "hello\n" and exits with `exitCode` (0 to 63). */
export function commandModule(exitCode) {
    return moduleOf([
        ...section(1, vector(types)),
        ...section(2, vector([functionImport('fd_write', 0), functionImport('proc_exit', 1)])),
        ...section(3, vector([[2]])),
        ...section(5, vector([[0x00, 0x01]])),
        ...section(
            7,
            vector([
                [...name('memory'), 0x02, 0x00],
                [...name('_start'), 0x00, 0x02],
            ]),
        ),
        ...section(10, vector([code([...writeHello, 0x41, exitCode, 0x10, 0x01])])),
        ...dataSection,
    ]);
}

/** A reactor that imports `env.memory` and writes "hello\n" from `_initialize`. */
export function reactorModule() {
    const memoryImport = [...name('env'), ...name('memory'), 0x02, 0x00, 0x01];

    return moduleOf([
        ...section(1, vector(types)),
        ...section(2, vector([functionImport('fd_write', 0), memoryImport])),
        ...section(3, vector([[2]])),
        ...section(7, vector([[...name('_initialize'), 0x00, 0x01]])),
        ...section(10, vector([code(writeHello)])),
        ...dataSection,
    ]);
}

/** A module whose `close(fd)` export calls fd_close(), so the import gets an i32. */
export function closeModule() {
    const closeType = functionType([I32], [I32]);

    return moduleOf([
        ...section(1, vector([closeType])),
        ...section(2, vector([functionImport('fd_close', 0)])),
        ...section(3, vector([[0]])),
        ...section(7, vector([[...name('close'), 0x00, 0x01]])),
        ...section(10, vector([code([0x20, 0x00, 0x10, 0x00])])),
    ]);
}
