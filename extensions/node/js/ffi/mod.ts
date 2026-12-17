import { primordials } from 'tuki:core/primordials';
import { byteView } from 'tuki:encoding/bytes';
import { bufferFrom, bufferIsBuffer } from 'tuki:node/buffer';
import { codedError, invalidArgType } from 'tuki:node/errors';
import {
    ffiOpen,
    ffiClose,
    ffiSymbol,
    ffiPrepare,
    ffiInvoke,
    ffiRawPointer,
    ffiRead,
    ffiWrite,
    ffiString,
    ffiCopy,
    ffiExport,
    ffiPointerBits,
    ffiCharSigned,
    ffiSuffix,
} from 'tuki:node-ffi/ops';

const {
    Error,
    TypeError,
    RangeError,
    NumberIsSafeInteger,
    ArrayIsArray,
    ArrayBufferIsView,
    ArrayBufferByteLength,
    ArrayBufferResizable,
    ArrayBufferDetached,
    TypedArrayBuffer,
    TypedArrayByteLength,
    TypedArraySet,
    ObjectCreate,
    ObjectKeys,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectPrototypeHasOwnProperty,
    BigInt,
    String,
    Uint8Array,
    SymbolDispose,
    StringPrototypeToLowerCase,
} = primordials;
const pointerMax = (1n << BigInt(ffiPointerBits())) - 1n;
const sizeMax = ffiPointerBits() === 32 ? 0xffffffff : 9007199254740991;

export const suffix = ffiSuffix();
export const types = ObjectFreeze({
    VOID: 'void',
    POINTER: 'pointer',
    BUFFER: 'buffer',
    ARRAY_BUFFER: 'arraybuffer',
    FUNCTION: 'function',
    BOOL: 'bool',
    CHAR: 'char',
    STRING: 'string',
    FLOAT: 'float',
    DOUBLE: 'double',
    INT_8: 'int8',
    UINT_8: 'uint8',
    INT_16: 'int16',
    UINT_16: 'uint16',
    INT_32: 'int32',
    UINT_32: 'uint32',
    INT_64: 'int64',
    UINT_64: 'uint64',
    FLOAT_32: 'float32',
    FLOAT_64: 'float64',
});

type Kind =
    | 'void'
    | 'i8'
    | 'u8'
    | 'i16'
    | 'u16'
    | 'i32'
    | 'u32'
    | 'i64'
    | 'u64'
    | 'f32'
    | 'f64'
    | 'pointer';
export interface Signature {
    return?: string;
    arguments?: string[];
}
type Definitions = Record<string, Signature>;
type ForeignFunction = ((...args: any[]) => any) & { readonly pointer: bigint };
const aliases: Record<string, Kind> = ObjectFreeze({
    __proto__: null,
    void: 'void',
    i8: 'i8',
    int8: 'i8',
    u8: 'u8',
    uint8: 'u8',
    bool: 'u8',
    char: ffiCharSigned() ? 'i8' : 'u8',
    i16: 'i16',
    int16: 'i16',
    u16: 'u16',
    uint16: 'u16',
    i32: 'i32',
    int32: 'i32',
    u32: 'u32',
    uint32: 'u32',
    i64: 'i64',
    int64: 'i64',
    u64: 'u64',
    uint64: 'u64',
    f32: 'f32',
    float: 'f32',
    float32: 'f32',
    f64: 'f64',
    double: 'f64',
    float64: 'f64',
    pointer: 'pointer',
    ptr: 'pointer',
    string: 'pointer',
    str: 'pointer',
    buffer: 'pointer',
    arraybuffer: 'pointer',
    function: 'pointer',
});
function kind(value: unknown): Kind {
    if (typeof value !== 'string' || aliases[value] === undefined)
        throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid FFI type: ' + String(value));
    return aliases[value];
}
function signature(value: Signature = {}) {
    if (value === null || typeof value !== 'object' || ArrayIsArray(value))
        throw invalidArgType('signature', 'of type object', value);
    const result = kind(value.return ?? 'void');
    const input = value.arguments ?? [];
    if (!ArrayIsArray(input)) throw invalidArgType('signature.arguments', 'an Array', input);
    const args: Kind[] = [];
    for (let i = 0; i < input.length; i++) {
        const type = kind(input[i]);
        if (type === 'void')
            throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'void is not an argument type');
        args[i] = type;
    }
    return { args, result };
}
function size(value: number, name: string): number {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsSafeInteger(value) || value < 0 || value > sizeMax)
        throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'Invalid ' + name);
    return value;
}
function pointerString(value: bigint): string {
    if (typeof value !== 'bigint') throw invalidArgType('pointer', 'of type bigint', value);
    if (value < 0n || value > pointerMax)
        throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'Native pointer out of range');
    return String(value);
}
function bigintResult(type: Kind): boolean {
    return type === 'i64' || type === 'u64' || type === 'pointer';
}
function decode(type: Kind, value: unknown): unknown {
    return bigintResult(type) ? BigInt(value as string) : value;
}
function scalar(type: Kind, value: unknown, safeNumber = false): number | string {
    if (type === 'i64' || type === 'u64') {
        if (safeNumber && typeof value === 'number' && NumberIsSafeInteger(value))
            value = BigInt(value);
        if (typeof value !== 'bigint') throw invalidArgType('value', 'of type bigint', value);
        const min = type === 'i64' ? -(1n << 63n) : 0n;
        const max = type === 'i64' ? (1n << 63n) - 1n : (1n << 64n) - 1n;
        if (value < min || value > max)
            throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'FFI integer out of range');
        return String(value);
    }
    if (typeof value !== 'number') throw invalidArgType('value', 'of type number', value);
    // Rust validates the exact integer bounds before invoking native code.
    return value;
}
function stableView(source: unknown): Uint8Array {
    const view = byteView(source);
    const backing = TypedArrayBuffer(view);
    try {
        ArrayBufferByteLength(backing);
    } catch {
        throw codedError(
            TypeError,
            'ERR_INVALID_ARG_VALUE',
            'SharedArrayBuffer pointers are not supported',
        );
    }
    if (ArrayBufferDetached(backing) || ArrayBufferResizable(backing))
        throw codedError(
            TypeError,
            'ERR_INVALID_ARG_VALUE',
            'FFI requires a fixed, attached ArrayBuffer',
        );
    return view;
}
export function getRawPointer(source: ArrayBuffer | ArrayBufferView): bigint {
    return BigInt(ffiRawPointer(stableView(source)));
}
function pointerArgument(value: unknown, roots: unknown[]): string {
    if (value === null || value === undefined) return '0';
    if (typeof value === 'bigint') return pointerString(value);
    const view =
        typeof value === 'string'
            ? stableView(bufferFrom(value + '\0', 'utf8'))
            : stableView(value);
    roots[roots.length] = view;
    return ffiRawPointer(view);
}
function objectCopy<T>(input: Record<string, T>): Record<string, T> {
    const output = {};
    const keys = ObjectKeys(input);
    for (let i = 0; i < keys.length; i++)
        ObjectDefineProperty(output, keys[i], {
            value: input[keys[i]],
            writable: true,
            enumerable: true,
            configurable: true,
        });
    return output as Record<string, T>;
}
function sameSignature(a: ReturnType<typeof signature>, b: ReturnType<typeof signature>) {
    if (a.result !== b.result || a.args.length !== b.args.length) return false;
    for (let i = 0; i < a.args.length; i++) if (a.args[i] !== b.args[i]) return false;
    return true;
}
function unsupported(feature: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', feature + ' is not implemented by Tuki');
}
function closed(): never {
    throw codedError(Error, 'ERR_INVALID_STATE', 'Dynamic library is closed');
}

export class DynamicLibrary {
    #handle: unknown;
    #path: string | null;
    #closed = false;
    #functions: Record<string, ForeignFunction> = ObjectCreate(null);
    #symbols: Record<string, bigint> = ObjectCreate(null);
    #signatures: Record<string, ReturnType<typeof signature>> = ObjectCreate(null);

    constructor(path: string | null) {
        if (path !== null && typeof path !== 'string')
            throw invalidArgType('path', 'a string or null', path);
        this.#path = path;
        this.#handle = ffiOpen(path);
    }
    get path() {
        return this.#path;
    }
    get functions() {
        return this.getFunctions();
    }
    get symbols() {
        return this.getSymbols();
    }
    #check() {
        if (this.#closed) closed();
    }
    close(): void {
        if (this.#closed) return;
        ffiClose(this.#handle);
        this.#closed = true;
        this.#handle = null;
        this.#functions = ObjectCreate(null);
        this.#symbols = ObjectCreate(null);
        this.#signatures = ObjectCreate(null);
    }
    getSymbol(name: string): bigint {
        this.#check();
        if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name);
        if (ObjectPrototypeHasOwnProperty(this.#symbols, name)) return this.#symbols[name];
        const address = BigInt(ffiSymbol(this.#handle, name));
        this.#symbols[name] = address;
        return address;
    }
    getSymbols(): Record<string, bigint> {
        this.#check();
        return objectCopy(this.#symbols);
    }
    getFunction(name: string, definition: Signature = {}): ForeignFunction {
        this.#check();
        if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name);
        const sig = signature(definition);
        if (ObjectPrototypeHasOwnProperty(this.#functions, name)) {
            if (!sameSignature(sig, this.#signatures[name]))
                throw codedError(
                    TypeError,
                    'ERR_INVALID_ARG_VALUE',
                    'Symbol already has a different FFI signature: ' + name,
                );
            return this.#functions[name];
        }
        const preparation = ffiPrepare(this.#handle, name, sig.args, sig.result);
        const prepared = preparation[0];
        const address = preparation[1];
        const pointer = BigInt(address);
        const invoke = ((...values: unknown[]) => {
            this.#check();
            if (values.length !== sig.args.length)
                throw codedError(
                    TypeError,
                    'ERR_INVALID_ARG_VALUE',
                    'Incorrect FFI argument count',
                );
            const args: unknown[] = [];
            const roots: unknown[] = [];
            for (let i = 0; i < sig.args.length; i++) {
                const type = sig.args[i];
                args[i] =
                    type === 'pointer'
                        ? pointerArgument(values[i], roots)
                        : scalar(type, values[i]);
            }
            // Passing roots keeps temporary C strings and borrowed views alive
            // throughout the synchronous native call.
            return decode(sig.result, ffiInvoke(this.#handle, prepared, args, roots));
        }) as ForeignFunction;
        ObjectDefineProperty(invoke, 'pointer', { value: pointer, enumerable: true });
        ObjectDefineProperty(invoke, 'name', { value: name, configurable: true });
        ObjectDefineProperty(invoke, 'length', { value: sig.args.length, configurable: true });
        this.#functions[name] = invoke;
        this.#symbols[name] = pointer;
        this.#signatures[name] = sig;
        return invoke;
    }
    getFunctions(definitions?: Definitions): Record<string, ForeignFunction> {
        this.#check();
        if (definitions === undefined) return objectCopy(this.#functions);
        if (definitions === null || typeof definitions !== 'object' || ArrayIsArray(definitions))
            throw invalidArgType('definitions', 'of type object', definitions);
        const result = ObjectCreate(null);
        const keys = ObjectKeys(definitions);
        for (let i = 0; i < keys.length; i++)
            result[keys[i]] = this.getFunction(keys[i], definitions[keys[i]]);
        return objectCopy(result);
    }
    registerCallback(_signature: Signature | Function, _callback?: Function): bigint {
        this.#check();
        return unsupported('FFI callbacks');
    }
    unregisterCallback(_pointer: bigint): void {
        this.#check();
        unsupported('FFI callbacks');
    }
    refCallback(_pointer: bigint): void {
        this.#check();
        unsupported('FFI callbacks');
    }
    unrefCallback(_pointer: bigint): void {
        this.#check();
        unsupported('FFI callbacks');
    }
}
if (SymbolDispose !== undefined)
    ObjectDefineProperty(DynamicLibrary.prototype, SymbolDispose, {
        value: DynamicLibrary.prototype.close,
        writable: true,
        configurable: true,
    });
export function dlopen(path: string | null, definitions?: Definitions) {
    const lib = new DynamicLibrary(path);
    try {
        const functions = lib.getFunctions(definitions);
        const handle = { lib, functions };
        if (SymbolDispose !== undefined)
            ObjectDefineProperty(handle, SymbolDispose, { value: () => lib.close() });
        return handle;
    } catch (error) {
        lib.close();
        throw error;
    }
}
export function dlclose(handle: DynamicLibrary): void {
    handle.close();
}
export function dlsym(handle: DynamicLibrary, symbol: string): bigint {
    return handle.getSymbol(symbol);
}

export function getInt8(pointer: bigint, offset = 0): number {
    return decode('i8', ffiRead(pointerString(pointer), size(offset, 'offset'), 'i8')) as number;
}
export function setInt8(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'i8', scalar('i8', value, true));
}
export function getUint8(pointer: bigint, offset = 0): number {
    return decode('u8', ffiRead(pointerString(pointer), size(offset, 'offset'), 'u8')) as number;
}
export function setUint8(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'u8', scalar('u8', value, true));
}
export function getInt16(pointer: bigint, offset = 0): number {
    return decode('i16', ffiRead(pointerString(pointer), size(offset, 'offset'), 'i16')) as number;
}
export function setInt16(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'i16', scalar('i16', value, true));
}
export function getUint16(pointer: bigint, offset = 0): number {
    return decode('u16', ffiRead(pointerString(pointer), size(offset, 'offset'), 'u16')) as number;
}
export function setUint16(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'u16', scalar('u16', value, true));
}
export function getInt32(pointer: bigint, offset = 0): number {
    return decode('i32', ffiRead(pointerString(pointer), size(offset, 'offset'), 'i32')) as number;
}
export function setInt32(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'i32', scalar('i32', value, true));
}
export function getUint32(pointer: bigint, offset = 0): number {
    return decode('u32', ffiRead(pointerString(pointer), size(offset, 'offset'), 'u32')) as number;
}
export function setUint32(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'u32', scalar('u32', value, true));
}
export function getInt64(pointer: bigint, offset = 0): bigint {
    return decode('i64', ffiRead(pointerString(pointer), size(offset, 'offset'), 'i64')) as bigint;
}
export function setInt64(pointer: bigint, offset: number, value: bigint | number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'i64', scalar('i64', value, true));
}
export function getUint64(pointer: bigint, offset = 0): bigint {
    return decode('u64', ffiRead(pointerString(pointer), size(offset, 'offset'), 'u64')) as bigint;
}
export function setUint64(pointer: bigint, offset: number, value: bigint | number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'u64', scalar('u64', value, true));
}
export function getFloat32(pointer: bigint, offset = 0): number {
    return decode('f32', ffiRead(pointerString(pointer), size(offset, 'offset'), 'f32')) as number;
}
export function setFloat32(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'f32', scalar('f32', value, true));
}
export function getFloat64(pointer: bigint, offset = 0): number {
    return decode('f64', ffiRead(pointerString(pointer), size(offset, 'offset'), 'f64')) as number;
}
export function setFloat64(pointer: bigint, offset: number, value: number): void {
    ffiWrite(pointerString(pointer), size(offset, 'offset'), 'f64', scalar('f64', value, true));
}

export function toString(pointer: bigint): string | null {
    return ffiString(pointerString(pointer)) ?? null;
}
export function toArrayBuffer(pointer: bigint, length: number, copy = true): ArrayBuffer {
    if (typeof copy !== 'boolean') throw invalidArgType('copy', 'of type boolean', copy);
    if (!copy) unsupported('Zero-copy foreign memory views');
    return ffiCopy(pointerString(pointer), size(length, 'length'));
}
export function toBuffer(
    pointer: bigint,
    length: number,
    copy = true,
): ReturnType<typeof bufferFrom> {
    return bufferFrom(toArrayBuffer(pointer, length, copy));
}
function exportBytes(source: unknown, pointer: bigint, length: number): void {
    // Native Bytes conversion snapshots the input before writing any foreign memory,
    // so overlapping source and destination are valid.
    ffiExport(pointerString(pointer), size(length, 'length'), byteView(source));
}
export function exportBuffer(
    buffer: ReturnType<typeof bufferFrom>,
    pointer: bigint,
    length: number,
): void {
    if (!bufferIsBuffer(buffer)) throw invalidArgType('buffer', 'a Buffer', buffer);
    exportBytes(buffer, pointer, length);
}
export function exportArrayBuffer(buffer: ArrayBuffer, pointer: bigint, length: number): void {
    try {
        ArrayBufferByteLength(buffer);
    } catch {
        throw invalidArgType('arrayBuffer', 'an ArrayBuffer', buffer);
    }
    exportBytes(buffer, pointer, length);
}
export function exportArrayBufferView(
    view: ArrayBufferView,
    pointer: bigint,
    length: number,
): void {
    if (!ArrayBufferIsView(view))
        throw invalidArgType('arrayBufferView', 'an ArrayBufferView', view);
    exportBytes(view, pointer, length);
}
export function exportString(
    string: string,
    pointer: bigint,
    length: number,
    encoding = 'utf8',
): void {
    if (typeof string !== 'string') throw invalidArgType('string', 'of type string', string);
    if (typeof encoding !== 'string') throw invalidArgType('encoding', 'of type string', encoding);
    const data = bufferFrom(string, encoding);
    const enc = StringPrototypeToLowerCase(encoding);
    const terminator =
        enc === 'utf16le' || enc === 'utf-16le' || enc === 'ucs2' || enc === 'ucs-2' ? 2 : 1;
    const bytes = new Uint8Array(TypedArrayByteLength(data) + terminator);
    TypedArraySet(bytes, data);
    exportBytes(bytes, pointer, length);
}

export default {
    DynamicLibrary,
    suffix,
    types,
    dlopen,
    dlclose,
    dlsym,
    getRawPointer,
    getInt8,
    setInt8,
    getUint8,
    setUint8,
    getInt16,
    setInt16,
    getUint16,
    setUint16,
    getInt32,
    setInt32,
    getUint32,
    setUint32,
    getInt64,
    setInt64,
    getUint64,
    setUint64,
    getFloat32,
    setFloat32,
    getFloat64,
    setFloat64,
    toString,
    toArrayBuffer,
    toBuffer,
    exportString,
    exportBuffer,
    exportArrayBuffer,
    exportArrayBufferView,
};
