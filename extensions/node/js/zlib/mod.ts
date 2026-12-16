import { primordials } from 'tuki:core/primordials';
import { bufferFrom, bufferAlloc } from 'tuki:node/buffer';
import { Transform } from 'node:stream';
import { nativeBytes } from 'tuki:encoding/bytes';
import {
    codedError,
    invalidArgType,
    validateBoolean,
    validateFunction,
    validateInteger,
    validateObject,
} from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { nativeCrc32, zlibCreate, zlibProcess, zlibSync, zlibAsync } from 'tuki:node-zlib/ops';

const {
    ArrayPrototypePush,
    Error,
    TypeError,
    RangeError,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeClear,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectCreate,
    ObjectKeys,
    NumberParseInt,
    StringPrototypeSlice,
    StringPrototypeStartsWith,
    String,
    StringPrototypeIncludes,
    TypedArrayBuffer,
    TypedArrayByteLength,
    PromisePrototypeThen,
    ArrayBufferIsView,
} = primordials;
export const Z_NO_FLUSH = 0;
export const Z_PARTIAL_FLUSH = 1;
export const Z_SYNC_FLUSH = 2;
export const Z_FULL_FLUSH = 3;
export const Z_FINISH = 4;
export const Z_BLOCK = 5;
export const Z_OK = 0;
export const Z_STREAM_END = 1;
export const Z_NEED_DICT = 2;
export const Z_ERRNO = -1;
export const Z_STREAM_ERROR = -2;
export const Z_DATA_ERROR = -3;
export const Z_MEM_ERROR = -4;
export const Z_BUF_ERROR = -5;
export const Z_VERSION_ERROR = -6;
export const Z_NO_COMPRESSION = 0;
export const Z_BEST_SPEED = 1;
export const Z_BEST_COMPRESSION = 9;
export const Z_DEFAULT_COMPRESSION = -1;
export const Z_FILTERED = 1;
export const Z_HUFFMAN_ONLY = 2;
export const Z_RLE = 3;
export const Z_FIXED = 4;
export const Z_DEFAULT_STRATEGY = 0;
export const Z_MIN_WINDOWBITS = 8;
export const Z_MAX_WINDOWBITS = 15;
export const Z_DEFAULT_WINDOWBITS = 15;
export const Z_MIN_CHUNK = 64;
export const Z_DEFAULT_CHUNK = 16384;
export const Z_MIN_MEMLEVEL = 1;
export const Z_MAX_MEMLEVEL = 9;
export const Z_DEFAULT_MEMLEVEL = 8;
export const Z_MIN_LEVEL = -1;
export const Z_MAX_LEVEL = 9;
export const Z_DEFAULT_LEVEL = -1;
export const DEFLATE = 1;
export const INFLATE = 2;
export const GZIP = 3;
export const GUNZIP = 4;
export const DEFLATERAW = 5;
export const INFLATERAW = 6;
export const UNZIP = 7;
const BROTLI_DECODE = 8;
const BROTLI_ENCODE = 9;
const BROTLI_OPERATION_PROCESS = 0;
const BROTLI_OPERATION_FLUSH = 1;
const BROTLI_OPERATION_FINISH = 2;
const BROTLI_OPERATION_EMIT_METADATA = 3;

// Node exposes the Brotli constants only through zlib.constants.
const brotliConstants = {
    BROTLI_DECODE,
    BROTLI_ENCODE,
    BROTLI_OPERATION_PROCESS,
    BROTLI_OPERATION_FLUSH,
    BROTLI_OPERATION_FINISH,
    BROTLI_OPERATION_EMIT_METADATA,
    BROTLI_PARAM_MODE: 0,
    BROTLI_MODE_GENERIC: 0,
    BROTLI_MODE_TEXT: 1,
    BROTLI_MODE_FONT: 2,
    BROTLI_DEFAULT_MODE: 0,
    BROTLI_PARAM_QUALITY: 1,
    BROTLI_MIN_QUALITY: 0,
    BROTLI_MAX_QUALITY: 11,
    BROTLI_DEFAULT_QUALITY: 11,
    BROTLI_PARAM_LGWIN: 2,
    BROTLI_MIN_WINDOW_BITS: 10,
    BROTLI_MAX_WINDOW_BITS: 24,
    BROTLI_LARGE_MAX_WINDOW_BITS: 30,
    BROTLI_DEFAULT_WINDOW: 22,
    BROTLI_PARAM_LGBLOCK: 3,
    BROTLI_MIN_INPUT_BLOCK_BITS: 16,
    BROTLI_MAX_INPUT_BLOCK_BITS: 24,
    BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: 4,
    BROTLI_PARAM_SIZE_HINT: 5,
    BROTLI_PARAM_LARGE_WINDOW: 6,
    BROTLI_PARAM_NPOSTFIX: 7,
    BROTLI_PARAM_NDIRECT: 8,
    BROTLI_DECODER_RESULT_ERROR: 0,
    BROTLI_DECODER_RESULT_SUCCESS: 1,
    BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT: 2,
    BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT: 3,
    BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION: 0,
    BROTLI_DECODER_PARAM_LARGE_WINDOW: 1,
    BROTLI_DECODER_NO_ERROR: 0,
    BROTLI_DECODER_SUCCESS: 1,
    BROTLI_DECODER_NEEDS_MORE_INPUT: 2,
    BROTLI_DECODER_NEEDS_MORE_OUTPUT: 3,
    BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE: -1,
    BROTLI_DECODER_ERROR_FORMAT_RESERVED: -2,
    BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE: -3,
    BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET: -4,
    BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME: -5,
    BROTLI_DECODER_ERROR_FORMAT_CL_SPACE: -6,
    BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE: -7,
    BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT: -8,
    BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1: -9,
    BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2: -10,
    BROTLI_DECODER_ERROR_FORMAT_TRANSFORM: -11,
    BROTLI_DECODER_ERROR_FORMAT_DICTIONARY: -12,
    BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS: -13,
    BROTLI_DECODER_ERROR_FORMAT_PADDING_1: -14,
    BROTLI_DECODER_ERROR_FORMAT_PADDING_2: -15,
    BROTLI_DECODER_ERROR_FORMAT_DISTANCE: -16,
    BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH: -17,
    BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET: -19,
    BROTLI_DECODER_ERROR_INVALID_ARGUMENTS: -20,
    BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES: -21,
    BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS: -22,
    BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP: -25,
    BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1: -26,
    BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2: -27,
    BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES: -30,
    BROTLI_DECODER_ERROR_UNREACHABLE: -31,
};

export const constants = ObjectFreeze({
    Z_NO_FLUSH,
    Z_PARTIAL_FLUSH,
    Z_SYNC_FLUSH,
    Z_FULL_FLUSH,
    Z_FINISH,
    Z_BLOCK,
    Z_OK,
    Z_STREAM_END,
    Z_NEED_DICT,
    Z_ERRNO,
    Z_STREAM_ERROR,
    Z_DATA_ERROR,
    Z_MEM_ERROR,
    Z_BUF_ERROR,
    Z_VERSION_ERROR,
    Z_NO_COMPRESSION,
    Z_BEST_SPEED,
    Z_BEST_COMPRESSION,
    Z_DEFAULT_COMPRESSION,
    Z_FILTERED,
    Z_HUFFMAN_ONLY,
    Z_RLE,
    Z_FIXED,
    Z_DEFAULT_STRATEGY,
    Z_MIN_WINDOWBITS,
    Z_MAX_WINDOWBITS,
    Z_DEFAULT_WINDOWBITS,
    Z_MIN_CHUNK,
    Z_DEFAULT_CHUNK,
    Z_MIN_MEMLEVEL,
    Z_MAX_MEMLEVEL,
    Z_DEFAULT_MEMLEVEL,
    Z_MIN_LEVEL,
    Z_MAX_LEVEL,
    Z_DEFAULT_LEVEL,
    DEFLATE,
    INFLATE,
    GZIP,
    GUNZIP,
    DEFLATERAW,
    INFLATERAW,
    UNZIP,
    ...brotliConstants,
});
const statusNames = [
    'Z_OK',
    'Z_STREAM_END',
    'Z_NEED_DICT',
    'Z_ERRNO',
    'Z_STREAM_ERROR',
    'Z_DATA_ERROR',
    'Z_MEM_ERROR',
    'Z_BUF_ERROR',
    'Z_VERSION_ERROR',
] as const;
const statusCodes = ObjectCreate(null);
for (let i = 0; i < statusNames.length; i++) {
    const name = statusNames[i];
    const code = constants[name];
    statusCodes[name] = code;
    statusCodes[code] = name;
}
export const codes = ObjectFreeze(statusCodes);

interface Options {
    level?: number;
    windowBits?: number;
    flush?: number;
    finishFlush?: number;
    chunkSize?: number;
    maxOutputLength?: number;
    strategy?: number;
    memLevel?: number;
    dictionary?: unknown;
    info?: boolean;
    params?: Record<number, number>;
    rejectGarbageAfterEnd?: boolean;
    [key: string]: any;
}
interface Configuration {
    level: number;
    window: number;
    flush: number;
    finish: number;
    limit: number;
    chunkSize: number;
    rejectGarbage: boolean;
    params: number[];
}
function unsupported(feature: string): Error {
    return codedError(
        Error,
        'ERR_NOT_IMPLEMENTED',
        'node:zlib: ' + feature + ' is not implemented',
    );
}
function isBrotli(mode: number): boolean {
    return mode === BROTLI_DECODE || mode === BROTLI_ENCODE;
}
function validateOptions(options: Options | undefined): Options {
    const opts = options ?? {};
    if (typeof opts !== 'object')
        throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'options must be an object');
    return opts;
}
function rejectGarbage(opts: Options): boolean {
    const reject = opts.rejectGarbageAfterEnd ?? false;
    validateBoolean(reject, 'options.rejectGarbageAfterEnd');
    return reject;
}
// Brotli parameters as flat [key, value] pairs. Like Node, unknown keys fail here and
// out-of-range values are left to the codec.
function brotliParams(opts: Options, mode: number): number[] {
    const result: number[] = [];
    if (opts.params === undefined) return result;
    validateObject(opts.params, 'options.params');
    const keys = ObjectKeys(opts.params);
    const lastKey = mode === BROTLI_ENCODE ? 8 : 1;
    for (let i = 0; i < keys.length; i++) {
        const key = NumberParseInt(keys[i], 10);
        if (!(key >= 0 && key <= lastKey) || `${key}` !== keys[i])
            throw codedError(
                RangeError,
                'ERR_BROTLI_INVALID_PARAM',
                `${keys[i]} is not a valid Brotli parameter`,
            );
        const value = opts.params[keys[i]];
        if (typeof value !== 'number')
            throw invalidArgType('options.params[key]', 'of type number', value);
        ArrayPrototypePush(result, key, value >>> 0);
    }
    return result;
}
function brotliConfig(opts: Options, mode: number): Configuration {
    const flush = opts.flush ?? BROTLI_OPERATION_PROCESS;
    const finish = opts.finishFlush ?? BROTLI_OPERATION_FINISH;
    const limit = opts.maxOutputLength ?? 64 * 1024 * 1024;
    const chunkSize = opts.chunkSize ?? 16384;
    validateInteger(flush, 'options.flush', 0, BROTLI_OPERATION_EMIT_METADATA);
    validateInteger(finish, 'options.finishFlush', 0, BROTLI_OPERATION_EMIT_METADATA);
    validateInteger(limit, 'options.maxOutputLength', 1, 0xffffffff);
    validateInteger(chunkSize, 'options.chunkSize', 64, 0xffffffff);
    if (opts.info) throw unsupported('The info option');
    return {
        level: 0,
        window: 0,
        flush,
        finish,
        limit,
        chunkSize,
        rejectGarbage: mode === BROTLI_DECODE && rejectGarbage(opts),
        params: brotliParams(opts, mode),
    };
}
function config(options: Options | undefined, mode: number): Configuration {
    const opts = validateOptions(options);
    if (isBrotli(mode)) return brotliConfig(opts, mode);
    const level = opts.level ?? -1;
    const window = opts.windowBits ?? 15;
    const flush = opts.flush ?? 0;
    const finish = opts.finishFlush ?? 4;
    const limit = opts.maxOutputLength ?? 64 * 1024 * 1024;
    const chunkSize = opts.chunkSize ?? 16384;
    validateInteger(level, 'options.level', -1, 9);
    validateInteger(window, 'options.windowBits', 8, 15);
    validateInteger(flush, 'options.flush', 0, 4);
    validateInteger(finish, 'options.finishFlush', 0, 4);
    validateInteger(limit, 'options.maxOutputLength', 1, 0xffffffff);
    validateInteger(chunkSize, 'options.chunkSize', 64, 0xffffffff);
    if (opts.dictionary !== undefined) throw unsupported('Preset dictionaries');
    if (opts.strategy !== undefined && opts.strategy !== 0)
        throw unsupported('Non-default compression strategies');
    if (opts.memLevel !== undefined && opts.memLevel !== 8)
        throw unsupported('Non-default memory levels');
    if (opts.info) throw unsupported('The info option');
    if (window === 8 && mode !== DEFLATERAW && mode !== INFLATERAW)
        throw unsupported('An 8-bit window outside raw DEFLATE');
    const decoding = mode === INFLATE || mode === GUNZIP || mode === INFLATERAW || mode === UNZIP;
    return {
        level: level === -1 ? 6 : level,
        window,
        flush,
        finish,
        limit,
        chunkSize,
        rejectGarbage: decoding && rejectGarbage(opts),
        params: [],
    };
}
function create(mode: number, config: Configuration): unknown {
    return zlibCreate(mode, config.level, config.window, config.rejectGarbage, config.params);
}
function asBytes(input: unknown): Uint8Array {
    return typeof input === 'string' ? bufferFrom(input) : nativeBytes(input);
}
const brotliDecoderFailure = 'Brotli decoding failed: ';
const trailingJunk = 'Trailing junk found after the end of the compressed stream';
function brotliErrorName(errno: number): string {
    const names = ObjectKeys(brotliConstants);
    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (
            StringPrototypeStartsWith(name, 'BROTLI_DECODER_ERROR_') &&
            brotliConstants[name] === errno
        )
            return name;
    }
    return 'BROTLI_DECODER_ERROR_UNREACHABLE';
}
function codecError(error: any): Error {
    const message = typeof error?.message === 'string' ? error.message : String(error);
    if (StringPrototypeIncludes(message, 'maxOutputLength'))
        return codedError(RangeError, 'ERR_BUFFER_TOO_LARGE', message);
    if (message === trailingJunk)
        return codedError(TypeError, 'ERR_TRAILING_JUNK_AFTER_STREAM_END', message);
    if (StringPrototypeStartsWith(message, brotliDecoderFailure)) {
        const errno = NumberParseInt(StringPrototypeSlice(message, brotliDecoderFailure.length));
        // Node names Brotli errors 'ERR_' plus the decoder error without its prefix.
        const name = StringPrototypeSlice(brotliErrorName(errno), 'BROTLI_DECODER'.length);
        const result = codedError(Error, 'ERR_' + name, 'Decompression failed') as Error & {
            errno?: number;
        };
        result.errno = errno;
        return result;
    }
    if (StringPrototypeIncludes(message, 'Unexpected end')) {
        const result = codedError(Error, 'Z_BUF_ERROR', 'unexpected end of file') as Error & {
            errno?: number;
        };
        result.errno = Z_BUF_ERROR;
        return result;
    }
    const result = codedError(Error, 'Z_DATA_ERROR', message) as Error & { errno?: number };
    result.errno = Z_DATA_ERROR;
    return result;
}

class ZlibBase extends Transform {
    #mode: number;
    #config: Configuration;
    #handle: unknown;
    // Flushes are ordinary ordered writable entries. The unique backing buffer
    // survives the stream layer's conversion to a Buffer view.
    #markers = new Map<ArrayBufferLike, number>();
    bytesWritten = 0;
    _defaultFlushFlag: number;
    _finishFlushFlag: number;
    constructor(mode: number, options: Options = {}) {
        super({
            ...options,
            objectMode: false,
            readableObjectMode: false,
            writableObjectMode: false,
            decodeStrings: true,
        });
        this.#mode = mode;
        this.#config = config(options, mode);
        this.#handle = create(mode, this.#config);
        this._defaultFlushFlag = this.#config.flush;
        this._finishFlushFlag = this.#config.finish;
    }
    get bytesRead(): number {
        return this.bytesWritten;
    }
    _transform(chunk: any, _encoding: any, callback: (error?: any, output?: any) => void): void {
        const input = asBytes(chunk);
        const key = TypedArrayBuffer(input);
        const marker = MapPrototypeGet(this.#markers, key);
        if (marker !== undefined) MapPrototypeDelete(this.#markers, key);
        const flush = marker ?? this.#config.flush;
        const pending = zlibProcess(this.#handle, input, flush, this.#config.limit);
        PromisePrototypeThen(
            pending,
            (output) => {
                if (this.destroyed) return;
                this.bytesWritten += TypedArrayByteLength(input);
                callback(undefined, TypedArrayByteLength(output) ? bufferFrom(output) : undefined);
            },
            (error) => callback(codecError(error)),
        );
    }
    _flush(callback: (error?: any, output?: any) => void): void {
        PromisePrototypeThen(
            zlibProcess(this.#handle, bufferAlloc(0), this.#config.finish, this.#config.limit),
            (output) => {
                if (!this.destroyed)
                    callback(
                        undefined,
                        TypedArrayByteLength(output) ? bufferFrom(output) : undefined,
                    );
            },
            (error) => callback(codecError(error)),
        );
    }
    flush(kind?: number | Function, callback?: Function): void {
        if (typeof kind === 'function') {
            callback = kind;
            kind = undefined;
        }
        const brotli = isBrotli(this.#mode);
        const mode = kind ?? (brotli ? BROTLI_OPERATION_FLUSH : Z_FULL_FLUSH);
        validateInteger(mode, 'kind', 0, brotli ? BROTLI_OPERATION_EMIT_METADATA : Z_BLOCK);
        if (callback !== undefined) validateFunction(callback, 'callback');
        if (this.destroyed || this.writableFinished) {
            if (callback) queueNextTick(callback);
            return;
        }
        if (this.writableEnded) {
            if (callback) this.once('end', callback);
            return;
        }
        const marker = bufferAlloc(0);
        MapPrototypeSet(this.#markers, TypedArrayBuffer(marker), mode);
        this.write(marker, (error?: Error) => {
            // Data pushed by Transform is drained on the next tick. Invoke a
            // successful flush callback only after that scheduled drain.
            if (!error && callback) queueNextTick(callback);
        });
    }
    reset(): void {
        if (this.destroyed)
            throw codedError(Error, 'ERR_INVALID_STATE', 'Compression stream is closed');
        this.#handle = create(this.#mode, this.#config);
        this.bytesWritten = 0;
    }
    close(callback?: Function): void {
        if (callback !== undefined) {
            validateFunction(callback, 'callback');
            if (this.closed) {
                queueNextTick(callback);
                return;
            }
            this.once('close', callback);
        }
        this.destroy();
    }
    _destroy(error: any, callback: Function): void {
        this.#handle = undefined;
        MapPrototypeClear(this.#markers);
        callback(error);
    }
}

class Zlib extends ZlibBase {
    params(_level: number, _strategy: number, _callback?: Function): void {
        throw unsupported('Changing compression parameters');
    }
}

// Node's Brotli inherits from Zlib, including params().
class Brotli extends Zlib {}

function sync(mode: number, input: unknown, options?: Options): any {
    const opts = config(options, mode);
    const data = asBytes(input);
    try {
        return bufferFrom(
            zlibSync(
                mode,
                data,
                opts.level,
                opts.window,
                opts.rejectGarbage,
                opts.params,
                opts.finish,
                opts.limit,
            ),
        );
    } catch (error) {
        throw codecError(error);
    }
}
function asyncCodec(
    mode: number,
    input: unknown,
    options: Options | Function | undefined,
    callback?: Function,
): void {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateFunction(callback, 'callback');
    const opts = config(options, mode);
    const data = asBytes(input);
    const done = callback;
    PromisePrototypeThen(
        zlibAsync(
            mode,
            data,
            opts.level,
            opts.window,
            opts.rejectGarbage,
            opts.params,
            opts.finish,
            opts.limit,
        ),
        (output) => {
            queueNextTick(done, [null, bufferFrom(output)]);
        },
        (error) => {
            queueNextTick(done, [codecError(error)]);
        },
    );
}

export class Deflate extends Zlib {
    constructor(options?: Options) {
        super(1, options);
    }
}
export function createDeflate(options?: Options): Deflate {
    return new Deflate(options);
}
export function deflateSync(input: unknown, options?: Options): any {
    return sync(1, input, options);
}
export function deflate(input: unknown, options?: Options | Function, callback?: Function): void {
    asyncCodec(1, input, options, callback);
}

export class Inflate extends Zlib {
    constructor(options?: Options) {
        super(2, options);
    }
}
export function createInflate(options?: Options): Inflate {
    return new Inflate(options);
}
export function inflateSync(input: unknown, options?: Options): any {
    return sync(2, input, options);
}
export function inflate(input: unknown, options?: Options | Function, callback?: Function): void {
    asyncCodec(2, input, options, callback);
}

export class Gzip extends Zlib {
    constructor(options?: Options) {
        super(3, options);
    }
}
export function createGzip(options?: Options): Gzip {
    return new Gzip(options);
}
export function gzipSync(input: unknown, options?: Options): any {
    return sync(3, input, options);
}
export function gzip(input: unknown, options?: Options | Function, callback?: Function): void {
    asyncCodec(3, input, options, callback);
}

export class Gunzip extends Zlib {
    constructor(options?: Options) {
        super(4, options);
    }
}
export function createGunzip(options?: Options): Gunzip {
    return new Gunzip(options);
}
export function gunzipSync(input: unknown, options?: Options): any {
    return sync(4, input, options);
}
export function gunzip(input: unknown, options?: Options | Function, callback?: Function): void {
    asyncCodec(4, input, options, callback);
}

export class DeflateRaw extends Zlib {
    constructor(options?: Options) {
        super(5, options);
    }
}
export function createDeflateRaw(options?: Options): DeflateRaw {
    return new DeflateRaw(options);
}
export function deflateRawSync(input: unknown, options?: Options): any {
    return sync(5, input, options);
}
export function deflateRaw(
    input: unknown,
    options?: Options | Function,
    callback?: Function,
): void {
    asyncCodec(5, input, options, callback);
}

export class InflateRaw extends Zlib {
    constructor(options?: Options) {
        super(6, options);
    }
}
export function createInflateRaw(options?: Options): InflateRaw {
    return new InflateRaw(options);
}
export function inflateRawSync(input: unknown, options?: Options): any {
    return sync(6, input, options);
}
export function inflateRaw(
    input: unknown,
    options?: Options | Function,
    callback?: Function,
): void {
    asyncCodec(6, input, options, callback);
}

export class Unzip extends Zlib {
    constructor(options?: Options) {
        super(7, options);
    }
}
export function createUnzip(options?: Options): Unzip {
    return new Unzip(options);
}
export function unzipSync(input: unknown, options?: Options): any {
    return sync(7, input, options);
}
export function unzip(input: unknown, options?: Options | Function, callback?: Function): void {
    asyncCodec(7, input, options, callback);
}
export class BrotliCompress extends Brotli {
    constructor(options?: Options) {
        super(BROTLI_ENCODE, options);
    }
}
export function createBrotliCompress(options?: Options): BrotliCompress {
    return new BrotliCompress(options);
}
export function brotliCompressSync(input: unknown, options?: Options): any {
    return sync(BROTLI_ENCODE, input, options);
}
export function brotliCompress(
    input: unknown,
    options?: Options | Function,
    callback?: Function,
): void {
    asyncCodec(BROTLI_ENCODE, input, options, callback);
}

export class BrotliDecompress extends Brotli {
    constructor(options?: Options) {
        super(BROTLI_DECODE, options);
    }
}
export function createBrotliDecompress(options?: Options): BrotliDecompress {
    return new BrotliDecompress(options);
}
export function brotliDecompressSync(input: unknown, options?: Options): any {
    return sync(BROTLI_DECODE, input, options);
}
export function brotliDecompress(
    input: unknown,
    options?: Options | Function,
    callback?: Function,
): void {
    asyncCodec(BROTLI_DECODE, input, options, callback);
}

export function crc32(data: unknown, value = 0): number {
    if (typeof data !== 'string' && !ArrayBufferIsView(data))
        throw invalidArgType(
            'data',
            'of type string or an instance of Buffer, TypedArray, or DataView',
            data,
        );
    validateInteger(value, 'value', 0, 0xffffffff);
    return nativeCrc32(asBytes(data), value);
}

const zlib = {
    crc32,
    constants,
    codes,
    Deflate,
    createDeflate,
    deflate,
    deflateSync,
    Inflate,
    createInflate,
    inflate,
    inflateSync,
    Gzip,
    createGzip,
    gzip,
    gzipSync,
    Gunzip,
    createGunzip,
    gunzip,
    gunzipSync,
    DeflateRaw,
    createDeflateRaw,
    deflateRaw,
    deflateRawSync,
    InflateRaw,
    createInflateRaw,
    inflateRaw,
    inflateRawSync,
    Unzip,
    createUnzip,
    unzip,
    unzipSync,
    BrotliCompress,
    createBrotliCompress,
    brotliCompress,
    brotliCompressSync,
    BrotliDecompress,
    createBrotliDecompress,
    brotliDecompress,
    brotliDecompressSync,
};

// Like Node, the legacy top-level constants are hidden, read-only, and skip Brotli.
const constantNames = ObjectKeys(constants);
for (let i = 0; i < constantNames.length; i++) {
    const name = constantNames[i];
    if (StringPrototypeStartsWith(name, 'BROTLI')) continue;
    ObjectDefineProperty(zlib, name, {
        value: constants[name],
        writable: false,
        enumerable: false,
        configurable: false,
    });
}

export default zlib;
