import { primordials } from 'tuki:core/primordials';
import { Buffer } from 'node:buffer';
import { Transform } from 'node:stream';
import { nativeBytes } from 'tuki:encoding/bytes';
import { codedError, validateInteger, validateFunction } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { zlibCreate, zlibProcess, zlibSync, zlibAsync } from 'tuki:node-zlib/ops';

const {
    Error,
    TypeError,
    RangeError,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeClear,
    ObjectFreeze,
    ObjectCreate,
    String,
    StringPrototypeIncludes,
    TypedArrayBuffer,
    TypedArrayByteLength,
    PromisePrototypeThen,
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
    [key: string]: any;
}
interface Configuration {
    level: number;
    window: number;
    flush: number;
    finish: number;
    limit: number;
    chunkSize: number;
}
function unsupported(feature: string): Error {
    return codedError(
        Error,
        'ERR_NOT_IMPLEMENTED',
        'node:zlib: ' + feature + ' is not implemented',
    );
}
function config(options: Options | undefined, mode: number): Configuration {
    const opts = options ?? {};
    if (typeof opts !== 'object')
        throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'options must be an object');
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
    return { level: level === -1 ? 6 : level, window, flush, finish, limit, chunkSize };
}
function asBytes(input: unknown): Uint8Array {
    return typeof input === 'string' ? Buffer.from(input) : nativeBytes(input);
}
function codecError(error: any): Error {
    const message = typeof error?.message === 'string' ? error.message : String(error);
    if (StringPrototypeIncludes(message, 'maxOutputLength'))
        return codedError(RangeError, 'ERR_BUFFER_TOO_LARGE', message);
    const code = StringPrototypeIncludes(message, 'Unexpected end')
        ? 'Z_BUF_ERROR'
        : 'Z_DATA_ERROR';
    const result = codedError(Error, code, message) as Error & { errno?: number };
    result.errno = constants[code];
    return result;
}

class Zlib extends Transform {
    #mode: number;
    #config: Configuration;
    #handle: unknown;
    // Flushes are ordinary ordered writable entries. The unique backing buffer
    // survives the stream layer's conversion to a Buffer view.
    #markers = new Map<ArrayBufferLike, number>();
    bytesWritten = 0;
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
        this.#handle = zlibCreate(mode, this.#config.level, this.#config.window);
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
                callback(undefined, TypedArrayByteLength(output) ? Buffer.from(output) : undefined);
            },
            (error) => callback(codecError(error)),
        );
    }
    _flush(callback: (error?: any, output?: any) => void): void {
        PromisePrototypeThen(
            zlibProcess(this.#handle, Buffer.alloc(0), this.#config.finish, this.#config.limit),
            (output) => {
                if (!this.destroyed)
                    callback(
                        undefined,
                        TypedArrayByteLength(output) ? Buffer.from(output) : undefined,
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
        const mode = kind ?? Z_FULL_FLUSH;
        validateInteger(mode, 'kind', 0, 4);
        if (callback !== undefined) validateFunction(callback, 'callback');
        if (this.destroyed || this.writableFinished) {
            if (callback) queueNextTick(callback);
            return;
        }
        if (this.writableEnded) {
            if (callback) this.once('end', callback);
            return;
        }
        const marker = Buffer.alloc(0);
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
        this.#handle = zlibCreate(this.#mode, this.#config.level, this.#config.window);
        this.bytesWritten = 0;
    }
    params(_level: number, _strategy: number, _callback?: Function): void {
        throw unsupported('Changing compression parameters');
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

function sync(mode: number, input: unknown, options?: Options): any {
    const opts = config(options, mode);
    const data = asBytes(input);
    try {
        return Buffer.from(zlibSync(mode, data, opts.level, opts.window, opts.finish, opts.limit));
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
        zlibAsync(mode, data, opts.level, opts.window, opts.finish, opts.limit),
        (output) => {
            queueNextTick(done, [null, Buffer.from(output)]);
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
export default {
    constants,
    codes,
    ...constants,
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
};
