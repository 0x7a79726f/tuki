import * as I from './intrinsics.mjs';

export class AssertionError extends I.ErrorConstructor {
    constructor(message) {
        super(message);
        this.name = 'AssertionError';
    }
}

function show(value, depth = 0, seen = []) {
    try {
        if (typeof value === 'string') return I.stringify(value);
        if (typeof value === 'number' && I.objectIs(value, -0)) return '-0';
        if (typeof value === 'bigint') return `${value}n`;
        if (value === null || typeof value !== 'object') return I.StringConstructor(value);

        for (let index = 0; index < seen.length; index++) {
            if (seen[index] === value) return '[Circular]';
        }
        if (depth === 3) return '[Object]';
        seen[seen.length] = value;

        let result = I.arrayIsArray(value) ? '[' : '{';

        const keys = I.ownKeys(value);

        let count = 0;

        for (let index = 0; index < keys.length && count < 12; index++) {
            const key = keys[index];

            const field = I.descriptor(value, key);
            if (!field.enumerable) continue;
            if (count++) result += ', ';
            result += `${I.StringConstructor(key)}: `;
            result += 'value' in field ? show(field.value, depth + 1, seen) : '[Accessor]';
        }

        return result + (I.arrayIsArray(value) ? ']' : '}');
    } catch {
        return '[Uninspectable value]';
    }
}

export function assert(condition, message = 'Expected a truthy value') {
    if (!condition) throw new AssertionError(message);
}

export function assertStrictEquals(actual, expected, message) {
    if (!I.objectIs(actual, expected)) {
        throw new AssertionError(message ?? `Expected ${show(expected)}, received ${show(actual)}`);
    }
}

export const assertSame = assertStrictEquals;

function enumerableKeys(value) {
    const keys = I.ownKeys(value);

    const result = [];

    for (let index = 0; index < keys.length; index++) {
        if (I.descriptor(value, keys[index]).enumerable) result[result.length] = keys[index];
    }

    return result;
}

function byteView(value, kind) {
    if (kind === I.dataViewPrototype) {
        return new I.DataViewConstructor(
            I.apply(I.dataViewBuffer, value, []),
            I.apply(I.dataViewOffset, value, []),
            I.apply(I.dataViewLength, value, []),
        );
    }
    if (I.isView(value)) {
        return new I.DataViewConstructor(
            I.apply(I.typedArrayBuffer, value, []),
            I.apply(I.typedArrayOffset, value, []),
            I.apply(I.typedArrayLength, value, []),
        );
    }

    return new I.DataViewConstructor(value);
}

function compare(actual, expected, left, right, path) {
    const same = I.objectIs(actual, expected);

    if (
        actual === null ||
        expected === null ||
        typeof actual !== 'object' ||
        typeof expected !== 'object'
    ) {
        if (same) return;

        throw new AssertionError(`${path}: expected ${show(expected)}, received ${show(actual)}`);
    }

    const kind = I.prototype(actual);
    assertStrictEquals(kind, I.prototype(expected), `${path}: prototypes differ`);

    for (let index = 0; index < left.length; index++) {
        if (left[index] === actual || right[index] === expected) {
            assert(
                left[index] === actual && right[index] === expected,
                `${path}: reference topology differs`,
            );
            return;
        }
    }
    left[left.length] = actual;
    right[right.length] = expected;
    if (I.arrayIsArray(actual))
        assertStrictEquals(actual.length, expected.length, `${path}: array lengths differ`);
    if (I.isView(actual) || kind === I.arrayBufferPrototype || kind === I.sharedBufferPrototype) {
        const first = byteView(actual, kind);

        const second = byteView(expected, kind);

        const length = I.apply(I.dataViewLength, first, []);
        assertStrictEquals(
            length,
            I.apply(I.dataViewLength, second, []),
            `${path}: byte lengths differ`,
        );

        for (let index = 0; index < length; index++) {
            assertStrictEquals(
                I.apply(I.dataViewByte, first, [index]),
                I.apply(I.dataViewByte, second, [index]),
                `${path}: byte ${index} differs`,
            );
        }
    } else if (kind === I.datePrototype) {
        assertStrictEquals(
            I.apply(I.dateTime, actual, []),
            I.apply(I.dateTime, expected, []),
            path,
        );
    } else if (kind === I.regexpPrototype) {
        assertStrictEquals(
            I.apply(I.regexpSource, actual, []),
            I.apply(I.regexpSource, expected, []),
            path,
        );
        assertStrictEquals(
            I.apply(I.regexpFlags, actual, []),
            I.apply(I.regexpFlags, expected, []),
            path,
        );
        assertStrictEquals(actual.lastIndex, expected.lastIndex, path);
    } else if (actual instanceof I.ErrorConstructor) {
        assertStrictEquals(actual.name, expected.name, path);
        assertStrictEquals(actual.message, expected.message, path);
        assertStrictEquals(actual.code, expected.code, path);
    } else if (!same && kind !== null && kind !== ObjectPrototype && !I.arrayIsArray(actual)) {
        // Opaque built-ins (including Map, Set and Promise) require identity.
        throw new AssertionError(`${path}: unsupported object type requires reference identity`);
    }

    const firstKeys = enumerableKeys(actual);

    const secondKeys = enumerableKeys(expected);
    assertStrictEquals(firstKeys.length, secondKeys.length, `${path}: own key counts differ`);

    for (let index = 0; index < firstKeys.length; index++) {
        const key = firstKeys[index];

        const first = I.descriptor(actual, key);

        const second = I.descriptor(expected, key);
        assert(second?.enumerable, `${path}: missing key ${I.StringConstructor(key)}`);
        assertStrictEquals('value' in first, 'value' in second, `${path}: descriptor kinds differ`);
        if ('value' in first) {
            compare(first.value, second.value, left, right, `${path}.${I.StringConstructor(key)}`);
        } else {
            assertStrictEquals(first.get, second.get, `${path}: getters differ`);
            assertStrictEquals(first.set, second.set, `${path}: setters differ`);
        }
    }
}

const ObjectPrototype = Object.prototype;

export function assertEquals(actual, expected, message) {
    try {
        compare(actual, expected, [], [], '$');
    } catch (error) {
        if (message !== undefined) throw new AssertionError(`${message}: ${error.message}`);
        throw error;
    }
}

function checkError(error, expected, message) {
    if (typeof expected === 'function') {
        assert(
            error instanceof expected,
            message ?? `Expected ${expected.name}, received ${show(error)}`,
        );
    } else if (expected !== undefined) {
        const keys = I.ownKeys(expected);

        for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            assertStrictEquals(
                error?.[key],
                expected[key],
                message ?? `Exception ${I.StringConstructor(key)} differs`,
            );
        }
    }

    return error;
}

export function assertThrows(operation, expected, message) {
    try {
        operation();
    } catch (error) {
        return checkError(error, expected, message);
    }
    throw new AssertionError(message ?? 'Expected an exception');
}

export async function assertRejects(operation, expected, message) {
    try {
        await (typeof operation === 'function' ? operation() : operation);
    } catch (error) {
        return checkError(error, expected, message);
    }
    throw new AssertionError(message ?? 'Expected a rejection');
}
