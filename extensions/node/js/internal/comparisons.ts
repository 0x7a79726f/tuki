import { primordials } from 'tuki:core/primordials';
import { byteView } from 'tuki:encoding/bytes';

const {
    ObjectIs,
    ObjectGetPrototypeOf,
    ObjectGetOwnPropertyDescriptor,
    RegExpPrototypeExec,
    ReflectOwnKeys,
    ArrayIsArray,
    ArrayBufferIsView,
    TypedArrayTag,
    ArrayBufferByteLength,
    SharedArrayBufferByteLength,
    DataViewBuffer,
    DatePrototypeGetTime,
    RegExpSource,
    RegExpPrototypeToString,
    ErrorIsError,
    MapPrototypeGetSize,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    SetPrototypeGetSize,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
    BooleanPrototypeValueOf,
    NumberPrototypeValueOf,
    StringPrototypeValueOf,
    BigIntPrototypeValueOf,
    SymbolPrototypeValueOf,
    WeakMapPrototypeHas,
    WeakSetPrototypeHas,
    ArrayPrototypePush,
    ArrayPrototypePop,
    TypedArrayLength,
} = primordials;

const boxed = [
    BooleanPrototypeValueOf,
    NumberPrototypeValueOf,
    StringPrototypeValueOf,
    BigIntPrototypeValueOf,
    SymbolPrototypeValueOf,
];
const sentinel = {};

function probe(check, value) {
    if (check === undefined) return undefined;
    try {
        return { value: check(value) };
    } catch {
        return undefined;
    }
}

function kind(value): string {
    if (ArrayIsArray(value)) return 'array';
    const tag = TypedArrayTag(value);
    if (tag !== undefined) return tag;
    if (probe(DataViewBuffer, value)) return 'DataView';
    if (probe(ArrayBufferByteLength, value)) return 'ArrayBuffer';
    if (probe(SharedArrayBufferByteLength, value)) return 'SharedArrayBuffer';
    if (probe(DatePrototypeGetTime, value)) return 'Date';
    if (probe(RegExpSource, value)) return 'RegExp';
    if (probe(MapPrototypeGetSize, value)) return 'Map';
    if (probe(SetPrototypeGetSize, value)) return 'Set';
    if (ErrorIsError?.(value)) return 'Error';
    if (probe((v) => WeakMapPrototypeHas(v, sentinel), value)) return 'opaque';
    if (probe((v) => WeakSetPrototypeHas(v, sentinel), value)) return 'opaque';
    for (let i = 0; i < boxed.length; i++) if (probe(boxed[i], value)) return 'boxed' + i;
    return 'object';
}

function ownEnumerable(value, strict: boolean) {
    const keys = ReflectOwnKeys(value);
    const result = [];
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!strict && typeof key === 'symbol') continue;
        if (ObjectGetOwnPropertyDescriptor(value, key)?.enumerable) ArrayPrototypePush(result, key);
    }
    return result;
}

// Pair stacks track the active comparison path, not all previously visited objects.
// This permits equal repeated values while terminating cyclic graphs.
export function deepEqual(
    a: unknown,
    b: unknown,
    strict = true,
    skipPrototype = false,
    partial = false,
): boolean {
    const left = [];
    const right = [];

    function compare(a, b): boolean {
        if (ObjectIs(a, b)) return true;
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
            if (
                strict ||
                (typeof a === 'object' && a !== null) ||
                (typeof b === 'object' && b !== null)
            )
                return false;
            return a == b || (a !== a && b !== b);
        }
        if (strict && !skipPrototype && ObjectGetPrototypeOf(a) !== ObjectGetPrototypeOf(b))
            return false;
        for (let i = 0; i < left.length; i++) {
            if (left[i] === a || right[i] === b) return left[i] === a && right[i] === b;
        }
        const type = kind(a);
        if (type !== kind(b) || type === 'opaque') return false;
        ArrayPrototypePush(left, a);
        ArrayPrototypePush(right, b);
        try {
            return compareObject(a, b, type);
        } finally {
            ArrayPrototypePop(left);
            ArrayPrototypePop(right);
        }
    }

    // Arrays own their length. A typed array's length is an intrinsic getter, and a DataView
    // has no indexed elements.
    function indexedLength(value): number {
        if (!ArrayBufferIsView(value)) return value.length;

        return TypedArrayTag(value) === undefined ? 0 : TypedArrayLength(value);
    }

    function compareObject(a, b, type): boolean {
        if (type === 'array') {
            if (!partial && a.length !== b.length) return false;
            if (partial) {
                if (a.length < b.length) return false;
                // Expected array elements must occur in order in the actual array.
                let cursor = 0;
                for (let i = 0; i < b.length; i++) {
                    if (!ObjectGetOwnPropertyDescriptor(b, i)) continue;
                    let found = false;
                    while (cursor < a.length) {
                        const index = cursor++;
                        if (ObjectGetOwnPropertyDescriptor(a, index) && compare(a[index], b[i])) {
                            found = true;
                            break;
                        }
                    }
                    if (!found) return false;
                }
            }
        }
        if (type === 'Date' && !ObjectIs(DatePrototypeGetTime(a), DatePrototypeGetTime(b)))
            return false;
        if (
            type === 'RegExp' &&
            (RegExpPrototypeToString(a) !== RegExpPrototypeToString(b) ||
                a.lastIndex !== b.lastIndex)
        )
            return false;
        if (
            type === 'Error' &&
            (a.name !== b.name ||
                a.message !== b.message ||
                !compare(a.cause, b.cause) ||
                !compare(a.errors, b.errors))
        )
            return false;
        if (type[0] === 'b' && type[1] === 'o' && type[2] === 'x') {
            const unbox = boxed[+type[5]];
            if (!ObjectIs(unbox(a), unbox(b))) return false;
        }
        if (type === 'ArrayBuffer' || type === 'SharedArrayBuffer' || ArrayBufferIsView(a)) {
            const first = byteView(a, true);
            const second = byteView(b, true);
            const firstLength = TypedArrayLength(first);
            const secondLength = TypedArrayLength(second);
            if (partial ? firstLength < secondLength : firstLength !== secondLength) return false;
            if (partial && firstLength !== secondLength) {
                let offset = 0;
                for (let i = 0; i < secondLength; i++) {
                    while (offset < firstLength && first[offset] !== second[i]) offset++;
                    if (offset === firstLength) return false;
                    offset++;
                }
            } else if (
                !strict &&
                (type === 'Float16Array' || type === 'Float32Array' || type === 'Float64Array')
            ) {
                const length = TypedArrayLength(b);
                for (let i = 0; i < length; i++) if (a[i] !== b[i]) return false;
            } else {
                for (let i = 0; i < secondLength; i++) if (first[i] !== second[i]) return false;
            }
        }
        }
        if (type === 'Map' || type === 'Set') {
            const map = type === 'Map';
            const size = map ? MapPrototypeGetSize : SetPrototypeGetSize;
            if (partial ? size(a) < size(b) : size(a) !== size(b)) return false;
            const iterate = map ? MapPrototypeEntries : SetPrototypeValues;
            const next = map ? MapIteratorPrototypeNext : SetIteratorPrototypeNext;
            const candidates = [];
            const rightIterator = iterate(partial ? a : b);
            while (true) {
                const item = next(rightIterator);
                if (item.done) break;
                ArrayPrototypePush(candidates, item.value);
            }
            const used = [];
            const leftIterator = iterate(partial ? b : a);
            while (true) {
                const item = next(leftIterator);
                if (item.done) break;
                let matched = false;
                for (let i = 0; i < candidates.length; i++) {
                    if (used[i]) continue;
                    if (
                        map
                            ? partial
                                ? compare(candidates[i][0], item.value[0]) &&
                                  compare(candidates[i][1], item.value[1])
                                : compare(item.value[0], candidates[i][0]) &&
                                  compare(item.value[1], candidates[i][1])
                            : partial
                              ? compare(candidates[i], item.value)
                              : compare(item.value, candidates[i])
                    ) {
                        used[i] = true;
                        matched = true;
                        break;
                    }
                }
                if (!matched) return false;
            }
        }
        const keys = ownEnumerable(partial ? b : a, strict);
        if (!partial && keys.length !== ownEnumerable(b, strict).length) return false;
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (
                partial &&
                (type === 'array' || ArrayBufferIsView(a)) &&
                typeof key === 'string' &&
                RegExpPrototypeExec(/^(?:0|[1-9][0-9]*)$/, key) !== null &&
                +key < indexedLength(b)
            )
                continue;
            if (
                !ObjectGetOwnPropertyDescriptor(partial ? a : b, key)?.enumerable ||
                !compare(a[key], b[key])
            )
                return false;
        }
        return true;
    }
    return compare(a, b);
}

export function partialDeepEqual(actual: unknown, expected: unknown): boolean {
    return deepEqual(actual, expected, true, true, true);
}
