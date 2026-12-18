// CompressionStream and DecompressionStream, following Node's
// lib/internal/webstreams/compression.js. They are globals, so this module stays small and
// loads zlib and the stream adapters only when a stream is constructed.
import { primordials } from 'tuki:core/primordials';
import { commonjsBuiltin } from 'tuki:core/ops';
import { lazyModule } from 'tuki:core/lazy';
import { codedError, invalidArgType } from 'tuki:node/errors';
import type { ReadableStream, WritableStream } from 'tuki:streams/interfaces';

const {
    ArrayBufferIsView,
    ArrayBufferByteLength,
    ObjectDefineProperties,
    SharedArrayBufferByteLength,
    String,
    SymbolFor,
    SymbolToStringTag,
    TypeError,
    DataViewBuffer,
    TypedArrayBuffer,
    TypedArrayTag,
} = primordials;

type Adapters = typeof import('tuki:node-stream/web-adapters');

const loadAdapters = lazyModule<Adapters>('tuki:node-stream/web-adapters');
const inspectSymbol = SymbolFor('nodejs.util.inspect.custom');

function isSharedArrayBuffer(value: unknown): boolean {
    if (SharedArrayBufferByteLength === undefined) return false;

    try {
        SharedArrayBufferByteLength(value);

        return true;
    } catch {
        return false;
    }
}

function isArrayBuffer(value: unknown): boolean {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;

    try {
        ArrayBufferByteLength(value);

        return true;
    } catch {
        return false;
    }
}

function viewBuffer(chunk: any): unknown {
    if (TypedArrayTag(chunk) !== undefined) return TypedArrayBuffer(chunk);

    return ArrayBufferIsView(chunk) ? DataViewBuffer(chunk) : chunk;
}

// The Compression Streams spec takes BufferSource chunks, which excludes shared memory.
function validateBufferSourceChunk(chunk: any): void {
    if (!ArrayBufferIsView(chunk) && !isArrayBuffer(chunk)) {
        throw invalidArgType(
            'chunk',
            'an instance of ArrayBuffer, Buffer, TypedArray, or DataView',
            chunk,
        );
    }

    const buffer = viewBuffer(chunk);

    if (isSharedArrayBuffer(buffer)) {
        throw invalidArgType(
            'chunk',
            'an instance of ArrayBuffer, Buffer, TypedArray, or DataView',
            chunk,
        );
    }
}

type Format = 'deflate' | 'deflate-raw' | 'gzip' | 'brotli';

function compressionFormat(value: unknown, constructorName: string): Format {
    const format = String(value);

    switch (format) {
        case 'deflate':
        case 'deflate-raw':
        case 'gzip':
        case 'brotli':
            return format;
        default:
            throw codedError(
                TypeError,
                'ERR_INVALID_ARG_VALUE',
                `Failed to construct '${constructorName}': 1st argument '${format}' is not a ` +
                    'valid enum value of type CompressionFormat.',
            );
    }
}

interface Pair {
    readable: ReadableStream;
    writable: WritableStream;
}

function webPair(handle: unknown): Pair {
    const adapters = loadAdapters();

    return adapters.newReadableWritablePairFromDuplex(handle, {
        [adapters.kValidateChunk]: validateBufferSourceChunk,
        [adapters.kDestroyOnSyncError]: true,
    });
}

function customInspect(
    self: object,
    name: string,
    pair: Pair,
    depth: number,
    options: any,
    inspect: any,
) {
    if (depth < 0) return self;

    const nested = { ...options, depth: options.depth == null ? null : options.depth - 1 };

    return `${name} ${inspect({ readable: pair.readable, writable: pair.writable }, nested)}`;
}

function zlib(): any {
    return commonjsBuiltin('node:zlib');
}

export class CompressionStream {
    #pair: Pair;

    constructor(format: unknown) {
        switch (compressionFormat(format, 'CompressionStream')) {
            case 'deflate':
                this.#pair = webPair(zlib().createDeflate());
                break;
            case 'deflate-raw':
                this.#pair = webPair(zlib().createDeflateRaw());
                break;
            case 'gzip':
                this.#pair = webPair(zlib().createGzip());
                break;
            case 'brotli':
                this.#pair = webPair(zlib().createBrotliCompress());
                break;
        }
    }

    get readable(): ReadableStream {
        return this.#pair.readable;
    }

    get writable(): WritableStream {
        return this.#pair.writable;
    }

    [inspectSymbol](depth: number, options: any, inspect: any) {
        return customInspect(this, 'CompressionStream', this.#pair, depth, options, inspect);
    }
}

export class DecompressionStream {
    #pair: Pair;

    constructor(format: unknown) {
        const options = { rejectGarbageAfterEnd: true };

        switch (compressionFormat(format, 'DecompressionStream')) {
            case 'deflate':
                this.#pair = webPair(zlib().createInflate(options));
                break;
            case 'deflate-raw':
                this.#pair = webPair(zlib().createInflateRaw(options));
                break;
            case 'gzip':
                this.#pair = webPair(zlib().createGunzip(options));
                break;
            case 'brotli':
                this.#pair = webPair(zlib().createBrotliDecompress(options));
                break;
        }
    }

    get readable(): ReadableStream {
        return this.#pair.readable;
    }

    get writable(): WritableStream {
        return this.#pair.writable;
    }

    [inspectSymbol](depth: number, options: any, inspect: any) {
        return customInspect(this, 'DecompressionStream', this.#pair, depth, options, inspect);
    }
}

function defineMembers(prototype: object, name: string): void {
    ObjectDefineProperties(prototype, {
        readable: { enumerable: true },
        writable: { enumerable: true },
        [SymbolToStringTag]: { configurable: true, value: name },
    });
}

defineMembers(CompressionStream.prototype, 'CompressionStream');
defineMembers(DecompressionStream.prototype, 'DecompressionStream');
