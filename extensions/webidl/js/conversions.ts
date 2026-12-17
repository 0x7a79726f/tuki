// Conversions from JavaScript values to Web IDL values:
// https://webidl.spec.whatwg.org/#js-to-idl
//
// Each converter takes the value and a context string used in error messages. Callers
// convert arguments and dictionary members in the order the specification gives, so the
// conversions here must not read anything beyond what their algorithm reads. Callers may
// load this module lazily, after user code has run, so it uses only primordials.
import { primordials } from 'tuki:core/primordials';
import { isObject } from 'tuki:webidl/interfaces';

const {
    Map,
    Number,
    String,
    Uint8Array,
    TypeError,
    WeakMap,
    ArrayBufferIsView,
    ArrayBufferByteLength,
    ArrayBufferDetached,
    ArrayBufferResizable,
    ArrayPrototypeIncludes,
    BigInt,
    BigIntAsIntN,
    BigIntAsUintN,
    DataViewBuffer,
    DataViewByteLength,
    DataViewByteOffset,
    MapPrototypeSet,
    MathFloor,
    MathFround,
    MathMax,
    MathMin,
    MathTrunc,
    NumberIsFinite,
    NumberIsNaN,
    ObjectCreate,
    ObjectFreeze,
    ObjectPrototypePropertyIsEnumerable,
    ReflectApply,
    ReflectOwnKeys,
    RegExpPrototypeExec,
    SharedArrayBufferByteLength,
    SharedArrayBufferGrowable,
    StringPrototypeToWellFormed,
    SymbolIterator,
    TypedArrayBuffer,
    TypedArrayByteLength,
    TypedArrayByteOffset,
    TypedArrayTag,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
} = primordials;

export { isObject };

export type Converter<T> = (value: unknown, context: string) => T;

export function toBoolean(value: unknown): boolean {
    return !!value;
}

// Unary plus is ToNumber. It throws for BigInt and Symbol values.
function toNumber(value: unknown): number {
    return +(value as number);
}

// Integer conversion modes, from the `[EnforceRange]` and `[Clamp]` extended attributes.
export const DEFAULT = 0;
export const ENFORCE_RANGE = 1;
export const CLAMP = 2;

export type IntegerMode = typeof DEFAULT | typeof ENFORCE_RANGE | typeof CLAMP;

// Rounds to the nearest integer, choosing the even one for ties.
function roundHalfToEven(value: number): number {
    const floor = MathFloor(value);
    const fraction = value - floor;

    if (fraction < 0.5) {
        return floor;
    }

    if (fraction > 0.5 || floor % 2 !== 0) {
        return floor + 1;
    }

    return floor;
}

// https://webidl.spec.whatwg.org/#abstract-opdef-converttoint
function convertToInt(
    value: unknown,
    bitLength: number,
    signed: boolean,
    mode: IntegerMode,
    context: string,
): number {
    let lowerBound: number;
    let upperBound: number;

    if (bitLength === 64) {
        upperBound = 2 ** 53 - 1;
        lowerBound = signed ? -(2 ** 53) + 1 : 0;
    } else if (signed) {
        lowerBound = -(2 ** (bitLength - 1));
        upperBound = 2 ** (bitLength - 1) - 1;
    } else {
        lowerBound = 0;
        upperBound = 2 ** bitLength - 1;
    }

    const number = toNumber(value);

    if (mode === ENFORCE_RANGE) {
        if (!NumberIsFinite(number)) {
            throw new TypeError(`${context} is not a finite number`);
        }

        // Adding zero turns -0 into +0.
        const integer = MathTrunc(number) + 0;

        if (integer < lowerBound || integer > upperBound) {
            throw new TypeError(
                `${context} is outside the range of ${lowerBound} to ${upperBound}`,
            );
        }

        return integer;
    }

    if (mode === CLAMP && !NumberIsNaN(number)) {
        return roundHalfToEven(MathMin(MathMax(number, lowerBound), upperBound)) + 0;
    }

    // The JavaScript integer operators implement the remaining steps for 32 bits and
    // less: NaN and infinities become zero, then the integer part wraps around.
    switch (bitLength) {
        case 8:
            return signed ? (number << 24) >> 24 : number & 0xff;
        case 16:
            return signed ? (number << 16) >> 16 : number & 0xffff;
        case 32:
            return signed ? number | 0 : number >>> 0;
    }

    if (!NumberIsFinite(number) || number === 0) {
        return 0;
    }

    // BigInt arithmetic keeps the 64-bit modulo exact. The result is then rounded to the
    // nearest Number, as converting the IDL value back to JavaScript does.
    const integer = BigInt(MathTrunc(number));

    return Number(signed ? BigIntAsIntN(64, integer) : BigIntAsUintN(64, integer));
}

export function toByte(value: unknown, context: string, mode: IntegerMode = DEFAULT): number {
    return convertToInt(value, 8, true, mode, context);
}

export function toOctet(value: unknown, context: string, mode: IntegerMode = DEFAULT): number {
    return convertToInt(value, 8, false, mode, context);
}

export function toShort(value: unknown, context: string, mode: IntegerMode = DEFAULT): number {
    return convertToInt(value, 16, true, mode, context);
}

export function toUnsignedShort(
    value: unknown,
    context: string,
    mode: IntegerMode = DEFAULT,
): number {
    return convertToInt(value, 16, false, mode, context);
}

export function toLong(value: unknown, context: string, mode: IntegerMode = DEFAULT): number {
    return convertToInt(value, 32, true, mode, context);
}

export function toUnsignedLong(
    value: unknown,
    context: string,
    mode: IntegerMode = DEFAULT,
): number {
    return convertToInt(value, 32, false, mode, context);
}

export function toLongLong(value: unknown, context: string, mode: IntegerMode = DEFAULT): number {
    return convertToInt(value, 64, true, mode, context);
}

export function toUnsignedLongLong(
    value: unknown,
    context: string,
    mode: IntegerMode = DEFAULT,
): number {
    return convertToInt(value, 64, false, mode, context);
}

// https://webidl.spec.whatwg.org/#js-double
export function toDouble(value: unknown, context: string): number {
    const number = toNumber(value);

    if (!NumberIsFinite(number)) {
        throw new TypeError(`${context} is not a finite number`);
    }

    return number;
}

export function toUnrestrictedDouble(value: unknown): number {
    return toNumber(value);
}

// https://webidl.spec.whatwg.org/#js-float
export function toFloat(value: unknown, context: string): number {
    const number = toNumber(value);

    if (!NumberIsFinite(number)) {
        throw new TypeError(`${context} is not a finite number`);
    }

    const float = MathFround(number);

    if (!NumberIsFinite(float)) {
        throw new TypeError(`${context} is outside the range of a float`);
    }

    return float;
}

export function toUnrestrictedFloat(value: unknown): number {
    return MathFround(toNumber(value));
}

// https://webidl.spec.whatwg.org/#js-DOMString
export function toDOMString(
    value: unknown,
    context: string,
    legacyNullToEmptyString = false,
): string {
    if (legacyNullToEmptyString && value === null) {
        return '';
    }

    if (typeof value === 'symbol') {
        throw new TypeError(`${context} cannot be converted from a Symbol to a string`);
    }

    return String(value);
}

// Any code unit above U+00FF, including lone surrogates.
const nonBytePattern = /[^\0-\xff]/;

// https://webidl.spec.whatwg.org/#js-ByteString
export function toByteString(value: unknown, context: string): string {
    const string = toDOMString(value, context);

    if (RegExpPrototypeExec(nonBytePattern, string) !== null) {
        throw new TypeError(`${context} is not a valid ByteString`);
    }

    return string;
}

// https://webidl.spec.whatwg.org/#js-USVString
export function toUSVString(value: unknown, context: string): string {
    return StringPrototypeToWellFormed(toDOMString(value, context));
}

// https://webidl.spec.whatwg.org/#js-object
export function toObject(value: unknown, context: string): object {
    if (!isObject(value)) {
        throw new TypeError(`${context} is not an object`);
    }

    return value;
}

// https://webidl.spec.whatwg.org/#js-enumeration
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

// https://webidl.spec.whatwg.org/#js-nullable-type
export function nullable<T>(converter: Converter<T>): Converter<T | null> {
    return (value, context) => {
        if (value === undefined || value === null) {
            return null;
        }

        return converter(value, context);
    };
}

// https://webidl.spec.whatwg.org/#js-sequence
//
// The value's own iterator is used, and `next` is read once. Web IDL does not close the
// iterator when an item conversion throws.
export function toSequence<T>(value: unknown, convert: Converter<T>, context: string): T[] {
    if (!isObject(value)) {
        throw new TypeError(`${context} cannot be converted to a sequence`);
    }

    const method = value[SymbolIterator];

    if (typeof method !== 'function') {
        throw new TypeError(`${context} cannot be converted to a sequence`);
    }

    const iterator: { next?: unknown } = ReflectApply(method, value, []);

    if (!isObject(iterator)) {
        throw new TypeError(`${context} iterator is not an object`);
    }

    const next = iterator.next;
    const list: T[] = [];
    let index = 0;

    while (true) {
        const result: { done?: unknown; value?: unknown } = ReflectApply(
            next as Function,
            iterator,
            [],
        );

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

// https://webidl.spec.whatwg.org/#js-record
//
// The result is a Map so that it keeps the order of the converted keys, including
// integer-like keys. Callers must read it through primordials.
export function toRecord<K extends string, V>(
    value: unknown,
    convertKey: Converter<K>,
    convertValue: Converter<V>,
    context: string,
): Map<K, V> {
    if (!isObject(value)) {
        throw new TypeError(`${context} cannot be converted to a record`);
    }

    const result = new Map<K, V>();
    const keys = ReflectOwnKeys(value);

    for (let index = 0; index < keys.length; index++) {
        const key = keys[index];

        // This reads the same [[GetOwnProperty]] result as a descriptor without
        // allocating a descriptor object.
        if (!ObjectPrototypePropertyIsEnumerable(value, key)) {
            continue;
        }

        // A symbol key fails the string conversion, as the specification requires.
        const typedKey = convertKey(key, `${context} key`);
        const typedValue = convertValue(value[key], `${context}[${typedKey}]`);

        MapPrototypeSet(result, typedKey, typedValue);
    }

    return result;
}

export interface DictionaryMember {
    readonly key: string;
    readonly converter: Converter<unknown>;
    readonly required?: boolean;
    // A default for an absent member. Web IDL defaults are primitives, null, empty
    // sequences, or empty dictionaries. Pass a primitive or null here and create
    // object defaults in the caller, so results never share an object.
    readonly defaultValue?: unknown;
}

export type DictionaryConverter<T> = (value: unknown, context: string) => T;

// The flattened members of each dictionary converter, inherited members first.
const dictionaryMembers = new WeakMap<Function, readonly DictionaryMember[]>();

function sortMembers(members: readonly DictionaryMember[]): DictionaryMember[] {
    const sorted: DictionaryMember[] = [];

    // Insertion sort by code unit order, which is how Web IDL orders members.
    for (let index = 0; index < members.length; index++) {
        const member = members[index];
        let position = sorted.length;

        while (position > 0 && sorted[position - 1].key > member.key) {
            sorted[position] = sorted[position - 1];
            position--;
        }

        sorted[position] = member;
    }

    return sorted;
}

// https://webidl.spec.whatwg.org/#js-dictionary
//
// Creates a converter for a dictionary type. Members are read in lexicographic order,
// with inherited members first. The result has a null prototype and holds only present
// members and members with defaults. Callers must not modify results, because absent
// dictionaries share one frozen result.
export function createDictionaryConverter<T>(
    name: string,
    members: readonly DictionaryMember[],
    parent?: DictionaryConverter<unknown>,
): DictionaryConverter<T> {
    const flattened: DictionaryMember[] = [];
    // Error contexts for each member, built once rather than on every conversion.
    const contexts: string[] = [];

    if (parent !== undefined) {
        const inherited = WeakMapPrototypeGet(dictionaryMembers, parent);

        if (inherited === undefined) {
            throw new TypeError(`${name} has a parent that is not a dictionary converter`);
        }

        for (let index = 0; index < inherited.length; index++) {
            flattened[flattened.length] = inherited[index];
        }
    }

    const own = sortMembers(members);

    for (let index = 0; index < own.length; index++) {
        flattened[flattened.length] = own[index];
    }

    for (let index = 0; index < flattened.length; index++) {
        contexts[index] = `${name}.${flattened[index].key}`;
    }

    let required = false;

    for (let index = 0; index < flattened.length; index++) {
        if (flattened[index].required) {
            required = true;
        }
    }

    // Without required members, undefined and null always convert to the same defaults.
    // Sharing one frozen result avoids an allocation on calls that omit the dictionary.
    let absent: T | undefined;

    const converter = (value: unknown, context: string): T => {
        if (value === undefined || value === null) {
            if (absent !== undefined) {
                return absent;
            }
        } else if (!isObject(value)) {
            throw new TypeError(`${context} cannot be converted to a dictionary of type ${name}`);
        }

        const dictionary = ObjectCreate(null);

        for (let index = 0; index < flattened.length; index++) {
            const member = flattened[index];
            const memberValue =
                value === undefined || value === null ? undefined : value[member.key];

            if (memberValue !== undefined) {
                dictionary[member.key] = member.converter(memberValue, contexts[index]);
            } else if (member.defaultValue !== undefined) {
                dictionary[member.key] = member.defaultValue;
            } else if (member.required) {
                throw new TypeError(`${name}: the required member '${member.key}' is missing`);
            }
        }

        return dictionary as T;
    };

    if (!required) {
        absent = ObjectFreeze(converter(undefined, name));
    }

    WeakMapPrototypeSet(dictionaryMembers, converter, flattened);

    return converter;
}

// Buffer conversion flags, from the `[AllowShared]` and `[AllowResizable]` extended
// attributes.
export const ALLOW_SHARED = 1;
export const ALLOW_RESIZABLE = 2;

// The brand checks below throw for other values, and creating the exception is much
// slower than these checks. Views and primitives are the common non-buffer inputs.
function cannotBeArrayBuffer(value: unknown): boolean {
    return (
        value === null ||
        (typeof value !== 'object' && typeof value !== 'function') ||
        ArrayBufferIsView(value)
    );
}

function isArrayBuffer(value: unknown): boolean {
    if (cannotBeArrayBuffer(value)) {
        return false;
    }

    try {
        ArrayBufferByteLength(value);

        return true;
    } catch {
        return false;
    }
}

function isSharedArrayBuffer(value: unknown): boolean {
    if (SharedArrayBufferByteLength === undefined || cannotBeArrayBuffer(value)) {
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

function resizableBufferError(context: string): TypeError {
    return new TypeError(`${context} must not be backed by a resizable buffer`);
}

// Checks the buffer behind a view. It is either an ArrayBuffer or a SharedArrayBuffer.
// The ArrayBuffer resizable getter throws only for a SharedArrayBuffer, so one call tests
// the type and reads the flag without throwing in the common case.
function checkViewBuffer(buffer: ArrayBufferLike, flags: number, context: string): void {
    let resizable: boolean;

    try {
        resizable = ArrayBufferResizable(buffer);
    } catch {
        checkSharedViewBuffer(buffer, flags, context);

        return;
    }

    if ((flags & ALLOW_RESIZABLE) === 0 && resizable) {
        throw resizableBufferError(context);
    }
}

function checkSharedViewBuffer(buffer: ArrayBufferLike, flags: number, context: string): void {
    if ((flags & ALLOW_SHARED) === 0) {
        throw new TypeError(`${context} must not be backed by a SharedArrayBuffer`);
    }

    if ((flags & ALLOW_RESIZABLE) === 0 && SharedArrayBufferGrowable(buffer)) {
        throw resizableBufferError(context);
    }
}

// https://webidl.spec.whatwg.org/#js-ArrayBuffer
export function toArrayBuffer(value: unknown, context: string, flags = 0): ArrayBuffer {
    if (!isArrayBuffer(value)) {
        throw new TypeError(`${context} is not an ArrayBuffer`);
    }

    if ((flags & ALLOW_RESIZABLE) === 0 && ArrayBufferResizable(value)) {
        throw resizableBufferError(context);
    }

    return value as ArrayBuffer;
}

// https://webidl.spec.whatwg.org/#js-SharedArrayBuffer
export function toSharedArrayBuffer(value: unknown, context: string, flags = 0): SharedArrayBuffer {
    if (!isSharedArrayBuffer(value)) {
        throw new TypeError(`${context} is not a SharedArrayBuffer`);
    }

    if ((flags & ALLOW_RESIZABLE) === 0 && SharedArrayBufferGrowable(value)) {
        throw resizableBufferError(context);
    }

    return value as SharedArrayBuffer;
}

// https://webidl.spec.whatwg.org/#js-ArrayBufferView
export function toArrayBufferView(value: unknown, context: string, flags = 0): ArrayBufferView {
    if (!ArrayBufferIsView(value)) {
        throw new TypeError(`${context} is not an ArrayBufferView`);
    }

    checkViewBuffer(viewBuffer(value as ArrayBufferView), flags, context);

    return value as ArrayBufferView;
}

// https://webidl.spec.whatwg.org/#js-typed-array
//
// `type` is the constructor name, such as `Uint8Array`. Subclasses are accepted because
// they have the same internal slots.
export function toTypedArray<T extends ArrayBufferView>(
    value: unknown,
    type: string,
    context: string,
    flags = 0,
): T {
    if (TypedArrayTag(value) !== type) {
        throw new TypeError(`${context} is not a ${type}`);
    }

    checkViewBuffer(TypedArrayBuffer(value as ArrayBufferView), flags, context);

    return value as T;
}

// A buffer source after conversion. Views and buffers may be shared only when the
// conversion allowed it.
export type BufferSourceValue = ArrayBufferView | ArrayBuffer;

// Reports whether a union conversion should select a buffer source member: the value is
// an object with an [[ArrayBufferData]] or [[ViewedArrayBuffer]] internal slot.
export function isBufferSource(value: unknown): boolean {
    return ArrayBufferIsView(value) || isArrayBuffer(value) || isSharedArrayBuffer(value);
}

// https://webidl.spec.whatwg.org/#BufferSource
//
// `BufferSource` is `(ArrayBufferView or ArrayBuffer)`. With `ALLOW_SHARED` it becomes
// `AllowSharedBufferSource`, which also accepts SharedArrayBuffers and shared views. The
// conversion only checks the type. Callers copy the bytes where their algorithm says to.
export function toBufferSource(value: unknown, context: string, flags = 0): BufferSourceValue {
    if (ArrayBufferIsView(value)) {
        checkViewBuffer(viewBuffer(value as ArrayBufferView), flags, context);

        return value as ArrayBufferView;
    }

    if (isArrayBuffer(value)) {
        if ((flags & ALLOW_RESIZABLE) === 0 && ArrayBufferResizable(value)) {
            throw resizableBufferError(context);
        }

        return value as ArrayBuffer;
    }

    if ((flags & ALLOW_SHARED) !== 0 && isSharedArrayBuffer(value)) {
        return toSharedArrayBuffer(value, context, flags) as unknown as BufferSourceValue;
    }

    throw new TypeError(`${context} is not a BufferSource`);
}

// https://webidl.spec.whatwg.org/#AllowSharedBufferSource
export function toAllowSharedBufferSource(value: unknown, context: string): BufferSourceValue {
    return toBufferSource(value, context, ALLOW_SHARED);
}

// A view of the bytes held by a converted buffer source. A detached buffer holds no
// bytes. Reading the view before any other JavaScript runs, or copying it, is equivalent
// to getting a copy of the bytes at that point.
export function bufferSourceView(source: BufferSourceValue): Uint8Array {
    if (!ArrayBufferIsView(source)) {
        if (isArrayBuffer(source) && ArrayBufferDetached(source)) {
            return new Uint8Array(0);
        }

        return new Uint8Array(source as ArrayBuffer);
    }

    const buffer = viewBuffer(source as ArrayBufferView);

    if (isArrayBuffer(buffer) && ArrayBufferDetached(buffer)) {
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

// https://webidl.spec.whatwg.org/#dfn-get-buffer-source-copy
export function bufferSourceCopy(source: BufferSourceValue): Uint8Array {
    // Copy a Uint8Array directly instead of through an intermediate view. A detached or
    // out-of-bounds view has no bytes, and copying it would throw.
    if (TypedArrayTag(source) === 'Uint8Array') {
        return TypedArrayByteLength(source as Uint8Array) === 0
            ? new Uint8Array(0)
            : new Uint8Array(source as Uint8Array);
    }

    return new Uint8Array(bufferSourceView(source));
}
