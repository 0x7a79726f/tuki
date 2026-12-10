import { primordials } from 'tuki:core/primordials';

const {
    Uint8Array,
    ArrayBufferIsView,
    ArrayBufferByteLength,
    ArrayBufferDetached,
    SharedArrayBufferByteLength,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayTag,
    DataViewBuffer,
    DataViewByteOffset,
    DataViewByteLength,
    TypeError,
} = primordials;

export function isArrayBuffer(value) {
    try {
        ArrayBufferByteLength(value);

        return true;
    } catch {}

    if (SharedArrayBufferByteLength) {
        try {
            SharedArrayBufferByteLength(value);

            return true;
        } catch {}
    }

    return false;
}

export function isUint8Array(value) {
    return TypedArrayTag(value) === 'Uint8Array';
}

export function isDetached(value) {
    try {
        return ArrayBufferDetached(value);
    } catch {
        return false;
    }
}

// Intrinsic getters respect view bounds even if user code shadows their properties.
export function byteView(value, allowDetached = false) {
    if (ArrayBufferIsView(value)) {
        if (TypedArrayTag(value) !== undefined) {
            const buffer = TypedArrayBuffer(value);

            if (allowDetached && isDetached(buffer)) return new Uint8Array(0);

            return new Uint8Array(buffer, TypedArrayByteOffset(value), TypedArrayByteLength(value));
        }

        const buffer = DataViewBuffer(value);

        if (allowDetached && isDetached(buffer)) return new Uint8Array(0);

        return new Uint8Array(buffer, DataViewByteOffset(value), DataViewByteLength(value));
    }

    if (isArrayBuffer(value))
        return allowDetached && isDetached(value) ? new Uint8Array(0) : new Uint8Array(value);
    throw new TypeError('Expected an ArrayBuffer or ArrayBuffer view');
}

export function nativeBytes(value, allowDetached = false) {
    const view = byteView(value, allowDetached);

    try {
        ArrayBufferByteLength(TypedArrayBuffer(view));

        return view;
    } catch {
        // Rust references must never alias memory concurrently writable by JS agents.
        return new Uint8Array(view);
    }
}

export function toDOMString(value: unknown): string {
    if (typeof value === 'symbol') throw new TypeError('Cannot convert a Symbol to a string');

    return primordials.String(value);
}

export function dictionary(value) {
    if (value === undefined || value === null) return {};

    if (typeof value !== 'object' && typeof value !== 'function') {
        throw new TypeError('Expected an options object');
    }

    return value;
}
