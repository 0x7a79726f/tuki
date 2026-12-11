// The Web IDL conversions that Web Crypto needs. This module is intentionally small
// and self-contained so it can move into a shared Web IDL extension later.

import { primordials } from 'tuki:core/primordials';

const {
    Uint8Array,
    TypeError,
    String,
    ArrayBufferIsView,
    ArrayBufferByteLength,
    ArrayBufferDetached,
    ArrayBufferResizable,
    SharedArrayBufferByteLength,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayTag,
    DataViewBuffer,
    DataViewByteOffset,
    DataViewByteLength,
    MathTrunc,
    NumberIsFinite,
    ReflectApply,
    SymbolIterator,
    ArrayPrototypeIncludes,
} = primordials;

export function isObject(value: unknown): value is object {
    return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

export function requiredArguments(present: number, required: number, context: string): void {
    if (present >= required) {
        return;
    }

    const noun = required === 1 ? 'argument' : 'arguments';

    throw new TypeError(`${context}: ${required} ${noun} required, but only ${present} present.`);
}

export function toDOMString(value: unknown, context: string): string {
    if (typeof value === 'symbol') {
        throw new TypeError(`${context} cannot be converted from a Symbol to a string`);
    }

    return String(value);
}

export function toBoolean(value: unknown): boolean {
    return !!value;
}

// Web IDL `[EnforceRange] unsigned long`.
export function toEnforcedUnsignedLong(value: unknown, context: string): number {
    // Unary plus throws for BigInt and Symbol values, as ToNumber does.
    const number = +(value as number);

    if (!NumberIsFinite(number)) {
        throw new TypeError(`${context} is not a finite number`);
    }

    const integer = MathTrunc(number);

    if (integer < 0 || integer > 0xffffffff) {
        throw new TypeError(`${context} is outside the range of 0 to 4294967295`);
    }

    return integer + 0;
}

export function toEnum<T extends string>(
    value: unknown,
    values: readonly T[],
    type: string,
    context: string,
): T {
    const string = toDOMString(value, context);

    if (!ArrayPrototypeIncludes(values, string)) {
        throw new TypeError(`${context} '${string}' is not a valid enum value of type ${type}`);
    }

    return string as T;
}

// Converts an iterable to a list. Iteration uses the value's own iterator, as Web IDL
// sequence conversion requires.
export function toSequence<T>(
    value: unknown,
    convert: (item: unknown, context: string) => T,
    context: string,
): T[] {
    if (!isObject(value)) {
        throw new TypeError(`${context} cannot be converted to a sequence`);
    }

    const method = value[SymbolIterator];

    if (typeof method !== 'function') {
        throw new TypeError(`${context} cannot be converted to a sequence`);
    }

    const iterator: { next?: Function } = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
        throw new TypeError(`${context} iterator is not an object`);
    }

    const next = iterator.next;
    const list: T[] = [];
    let index = 0;

    while (true) {
        const result: { done?: unknown; value?: unknown } = ReflectApply(next, iterator, []);

        if (!isObject(result)) {
            throw new TypeError(`${context} iterator result is not an object`);
        }

        if (result.done) {
            return list;
        }

        list[index] = convert(result.value, `${context}[${index}]`);
        index++;
    }
}

function isArrayBuffer(value: unknown): boolean {
    try {
        ArrayBufferByteLength(value);

        return true;
    } catch {
        return false;
    }
}

function isSharedArrayBuffer(value: unknown): boolean {
    if (SharedArrayBufferByteLength === undefined) {
        return false;
    }

    try {
        SharedArrayBufferByteLength(value);

        return true;
    } catch {
        return false;
    }
}

function viewBuffer(view: ArrayBufferView): ArrayBufferLike {
    return TypedArrayTag(view) === undefined ? DataViewBuffer(view) : TypedArrayBuffer(view);
}

// Without `[AllowShared]` and `[AllowResizable]`, Web IDL rejects shared and
// resizable backing buffers.
function checkBuffer(buffer: ArrayBufferLike, context: string): void {
    if (isSharedArrayBuffer(buffer)) {
        throw new TypeError(`${context} must not be backed by a SharedArrayBuffer`);
    }

    if (ArrayBufferResizable(buffer)) {
        throw new TypeError(`${context} must not be backed by a resizable ArrayBuffer`);
    }
}

export function isBufferSource(value: unknown): boolean {
    return ArrayBufferIsView(value) || isArrayBuffer(value) || isSharedArrayBuffer(value);
}

// Web IDL `ArrayBufferView`.
export function toArrayBufferView(value: unknown, context: string): ArrayBufferView {
    if (!ArrayBufferIsView(value)) {
        throw new TypeError(`${context} is not an ArrayBufferView`);
    }

    checkBuffer(viewBuffer(value as ArrayBufferView), context);

    return value as ArrayBufferView;
}

// A non-shared `ArrayBuffer` or view. The DOM `BufferSource` type excludes views typed
// over `ArrayBufferLike`.
export type BufferSourceValue = ArrayBufferView | ArrayBuffer;

// Web IDL `BufferSource`. The conversion only checks the type. Callers copy the
// bytes at the point where the algorithm requires it.
export function toBufferSource(value: unknown, context: string): BufferSourceValue {
    if (ArrayBufferIsView(value)) {
        return toArrayBufferView(value, context);
    }

    if (!isArrayBuffer(value)) {
        throw new TypeError(`${context} is not a BufferSource`);
    }

    checkBuffer(value as ArrayBuffer, context);

    return value as ArrayBuffer;
}

// A view of the bytes held by a converted buffer source. A detached buffer holds
// no bytes. Native operations read the view before any other JavaScript runs, or
// copy it, which is equivalent to getting a copy of the bytes at that point.
export function bufferSourceView(source: BufferSourceValue): Uint8Array {
    if (ArrayBufferIsView(source)) {
        const buffer = viewBuffer(source as ArrayBufferView);

        if (ArrayBufferDetached(buffer)) {
            return new Uint8Array(0);
        }

        if (TypedArrayTag(source) === undefined) {
            return new Uint8Array(
                buffer,
                DataViewByteOffset(source as DataView),
                DataViewByteLength(source as DataView),
            );
        }

        return new Uint8Array(
            buffer,
            TypedArrayByteOffset(source as ArrayBufferView),
            TypedArrayByteLength(source as ArrayBufferView),
        );
    }

    if (ArrayBufferDetached(source)) {
        return new Uint8Array(0);
    }

    return new Uint8Array(source as ArrayBuffer);
}
