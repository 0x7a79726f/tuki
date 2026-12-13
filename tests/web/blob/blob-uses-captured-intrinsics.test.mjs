// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

// Captured before the test replaces them.
const { defineProperty, getOwnPropertyDescriptor } = Object;

function poison() {
    throw new Error('A replaced intrinsic was used');
}

function replaceAll(replacements) {
    const restores = [];

    for (let index = 0; index < replacements.length; index++) {
        const target = replacements[index][0];
        const key = replacements[index][1];
        const descriptor = getOwnPropertyDescriptor(target, key);

        defineProperty(target, key, { value: poison, writable: true, configurable: true });
        restores[restores.length] = () => defineProperty(target, key, descriptor);
    }

    return () => {
        for (let index = 0; index < restores.length; index++) {
            restores[index]();
        }
    };
}

function replaceGetter(target, key) {
    const descriptor = getOwnPropertyDescriptor(target, key);

    defineProperty(target, key, { get: poison, configurable: true });

    return () => defineProperty(target, key, descriptor);
}

test('Blob, File, and object URLs use captured intrinsics', async () => {
    // The Web IDL conversions load on first use, after this point.
    const restore = replaceAll([
        [Function.prototype, 'call'],
        [Function.prototype, 'apply'],
        [Reflect, 'apply'],
        [Object, 'defineProperty'],
        [Promise, 'resolve'],
        [Date, 'now'],
        [Math, 'max'],
        [Math, 'min'],
        [String.prototype, 'toLowerCase'],
        [String.prototype, 'charCodeAt'],
        [String.prototype, 'indexOf'],
        [String.prototype, 'slice'],
        [Blob.prototype, 'text'],
        [Blob.prototype, 'stream'],
        [TextDecoder.prototype, 'decode'],
        [ReadableStream.prototype, 'pipeThrough'],
        [ReadableStream.prototype, 'pipeTo'],
        [URL, 'parse'],
        [URL, 'canParse'],
    ]);
    const restoreHref = replaceGetter(URL.prototype, 'href');
    const restoreSize = replaceGetter(Blob.prototype, 'size');
    let decoded = '';
    let copy;
    let file;

    try {
        const blob = new Blob(['a', new Uint8Array(1)], { type: 'Text/Plain' });

        file = new File([blob.slice(0, 1, 'A/B')], 'name');
        copy = structuredClone(file);
        for await (const chunk of file.textStream()) {
            decoded += chunk;
        }

        URL.revokeObjectURL(URL.createObjectURL(blob) + '#x');
    } finally {
        restoreSize();
        restoreHref();
        restore();
    }

    equal(decoded, 'a');
    equal(file.type, '');
    equal(copy.name, 'name');
    equal(await copy.text(), 'a');
});
