import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { test } from '../../harness/mod.mjs';

const I32 = 0x7f;
const FUNC = 0x00;
const GLOBAL = 0x03;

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

function code(body) {
    const expression = [0x00, ...body, 0x0b];
    return [...unsigned(expression.length), ...expression];
}

function wasm(...sections) {
    return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}

// Imports double() from ./math.mjs and exports quad(), under two names, and a global.
const quadModule = wasm(
    section(1, vector([[0x60, ...vector([I32]), ...vector([I32])]])),
    section(2, vector([[...name('./math.mjs'), ...name('double'), FUNC, 0x00]])),
    section(3, vector([[0x00]])),
    section(6, vector([[I32, 0x00, 0x41, 42, 0x0b]])),
    section(
        7,
        vector([
            [...name('quad'), FUNC, 0x01],
            [...name('not an identifier'), FUNC, 0x01],
            [...name('answer'), GLOBAL, 0x00],
        ]),
    ),
    section(10, vector([code([0x20, 0x00, 0x10, 0x00, 0x10, 0x00])])),
);

// Exports a mutable global, which another module can only import as a Global object.
const counterModule = wasm(
    section(6, vector([[I32, 0x01, 0x41, 7, 0x0b]])),
    section(7, vector([[...name('counter'), GLOBAL, 0x00]])),
);

// Imports the mutable global of ./counter.wasm and exports a function that reads it.
const readerModule = wasm(
    section(1, vector([[0x60, 0x00, ...vector([I32])]])),
    section(2, vector([[...name('./counter.wasm'), ...name('counter'), GLOBAL, I32, 0x01]])),
    section(3, vector([[0x00]])),
    section(7, vector([[...name('read'), FUNC, 0x00]])),
    section(10, vector([code([0x23, 0x00])])),
);

const reservedModule = wasm(
    section(1, vector([[0x60, 0x00, 0x00]])),
    section(3, vector([[0x00]])),
    section(7, vector([[...name('wasm:reserved'), FUNC, 0x00]])),
    section(10, vector([code([])])),
);

// Each test gets its own directory, so that every import is a new module.
function directory(files) {
    // The real path, as module identities use it.
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-wasm-esm-')));

    for (const [file, contents] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), contents);
    }

    return root;
}

async function importFrom(root, file) {
    return import(pathToFileURL(path.join(root, file)).href);
}

test('a WebAssembly file imports JavaScript and exports its functions and globals', async () => {
    const root = directory({
        'quad.wasm': quadModule,
        'math.mjs': 'export const double = (value) => value * 2;\n',
    });

    try {
        const namespace = await importFrom(root, 'quad.wasm');

        assert.equal(namespace.quad(3), 12);
        assert.equal(namespace['not an identifier'], namespace.quad);
        assert.equal(namespace.answer, 42);
        assert.deepEqual(Object.keys(namespace), ['answer', 'not an identifier', 'quad']);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('JavaScript imports a WebAssembly file with static imports', async () => {
    const root = directory({
        'quad.wasm': quadModule,
        'math.mjs': 'export const double = (value) => value * 2;\n',
        'main.mjs': 'import { quad } from "./quad.wasm";\nexport const result = quad(5);\n',
    });

    try {
        const { result } = await importFrom(root, 'main.mjs');

        assert.equal(result, 20);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('a WebAssembly file imports the mutable global of another one', async () => {
    const root = directory({ 'counter.wasm': counterModule, 'reader.wasm': readerModule });

    try {
        const counter = await importFrom(root, 'counter.wasm');
        const reader = await importFrom(root, 'reader.wasm');

        assert.equal(counter.counter, 7);
        assert.equal(reader.read(), 7);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('names with the reserved wasm: prefix fail to link', async () => {
    const root = directory({ 'reserved.wasm': reservedModule });

    try {
        await assert.rejects(importFrom(root, 'reserved.wasm'), (error) => {
            assert.ok(error instanceof WebAssembly.LinkError);
            assert.match(error.message, /Invalid Wasm export name "wasm:reserved"/);
            return true;
        });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('a compile error names the file', async () => {
    const root = directory({ 'broken.wasm': new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x02]) });

    try {
        await assert.rejects(importFrom(root, 'broken.wasm'), (error) => {
            assert.ok(error instanceof WebAssembly.CompileError);
            assert.ok(error.message.startsWith(path.join(root, 'broken.wasm')));
            return true;
        });
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});

test('an extensionless WebAssembly file in a module package is imported', async () => {
    const root = directory({
        'package.json': '{ "type": "module" }\n',
        quad: quadModule,
        'math.mjs': 'export const double = (value) => value * 2;\n',
    });

    try {
        const { quad } = await importFrom(root, 'quad');

        assert.equal(quad(1), 4);
    } finally {
        fs.rmSync(root, { recursive: true });
    }
});
