// Adapters between Node streams and Web Streams, ported from Node's
// lib/internal/webstreams/adapters.js for CompressionStream and DecompressionStream.
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType, validateObject } from 'tuki:node/errors';
import { isAnyArrayBuffer } from 'node:util/types';
import { isDestroyed, isReadable, isWritable } from 'tuki:node-stream/core';
import { finished } from 'tuki:node-stream/utilities';
import {
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    ReadableStream,
    WritableStream,
} from 'tuki:streams/interfaces';

const {
    Promise: PromiseCtor,
    PromisePrototypeThen,
    PromiseResolve,
    StringPrototypeStartsWith,
    Symbol,
    TypeError,
    Uint8Array,
} = primordials;

export const kValidateChunk = Symbol('kValidateChunk');
export const kDestroyOnSyncError = Symbol('kDestroyOnSyncError');

interface Resolvers {
    promise: Promise<void>;
    resolve: () => void;
    reject: (reason: unknown) => void;
}

const noop = () => {};

function isZlibFailure(code: unknown): boolean {
    switch (code) {
        case 'Z_NEED_DICT':
        case 'Z_ERRNO':
        case 'Z_STREAM_ERROR':
        case 'Z_DATA_ERROR':
        case 'Z_MEM_ERROR':
        case 'Z_BUF_ERROR':
        case 'Z_VERSION_ERROR':
            return true;
        default:
            return false;
    }
}

function withResolvers(): Resolvers {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new PromiseCtor<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });

    return { promise, resolve, reject };
}

function abortError(cause?: unknown): Error {
    const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted') as Error & {
        cause?: unknown;
    };
    error.name = 'AbortError';
    if (cause !== undefined) error.cause = cause;

    return error;
}

function destroy(stream: any, reason: unknown): void {
    if (!isDestroyed(stream)) stream.destroy(reason);
}

// Web Streams report premature closes as AbortError and codec failures as TypeError,
// keeping the original error as the cause.
function handleKnownInternalErrors(cause: any): unknown {
    const code = cause?.code;

    if (code === 'ERR_STREAM_PREMATURE_CLOSE') return abortError(cause);

    // Brotli decoder codes are 'ERR_' plus names such as '_ERROR_FORMAT_PADDING_2'.
    const brotliFailure =
        typeof code === 'string' && StringPrototypeStartsWith(code, 'ERR__ERROR_');

    if (isZlibFailure(code) || brotliFailure) {
        const error = new TypeError(undefined, { cause }) as TypeError & { code?: string };
        error.code = code;

        return error;
    }

    return cause;
}

function chunkSize(chunk: any): number {
    return chunk?.byteLength ?? chunk?.length ?? 1;
}

export function newWritableStreamFromStreamWritable(
    streamWritable: any,
    options: any = {},
): WritableStream {
    if (typeof streamWritable?.write !== 'function' || typeof streamWritable?.on !== 'function') {
        throw invalidArgType('streamWritable', 'an instance of stream.Writable', streamWritable);
    }

    if (isDestroyed(streamWritable) || !isWritable(streamWritable)) {
        const writable = new WritableStream();
        writable.close();

        return writable;
    }

    const highWaterMark = streamWritable.writableHighWaterMark;
    const strategy = streamWritable.writableObjectMode
        ? new CountQueuingStrategy({ highWaterMark })
        : { highWaterMark, size: chunkSize };

    let controller: WritableStreamDefaultController | undefined;
    let backpressure: Resolvers | undefined;
    let closed: Resolvers | undefined;

    const cleanup = finished(streamWritable, (failure: unknown) => {
        const error = handleKnownInternalErrors(failure);

        cleanup();
        // Legacy streams may emit 'error' again after finishing.
        streamWritable.on('error', noop);

        if (error != null) {
            backpressure?.reject(error);

            // A pending close() must reject when the stream fails while closing.
            if (closed !== undefined) {
                closed.reject(error);
                closed = undefined;
            }

            controller?.error(error);
            controller = undefined;

            return;
        }

        if (closed !== undefined) {
            closed.resolve();
            closed = undefined;

            return;
        }

        controller?.error(abortError());
        controller = undefined;
    });

    streamWritable.on('drain', () => backpressure?.resolve());

    return new WritableStream(
        {
            start(writableController) {
                controller = writableController;
            },

            write(chunk) {
                try {
                    options[kValidateChunk]?.(chunk);

                    if (!streamWritable.writableObjectMode && isAnyArrayBuffer(chunk)) {
                        chunk = new Uint8Array(chunk);
                    }

                    if (streamWritable.writableNeedDrain || !streamWritable.write(chunk)) {
                        const pending = withResolvers();
                        backpressure = pending;

                        if (!streamWritable.writableNeedDrain) pending.resolve();

                        const release = () => {
                            if (backpressure === pending) backpressure = undefined;
                        };

                        return PromisePrototypeThen(pending.promise, release, (error) => {
                            release();
                            throw error;
                        });
                    }
                } catch (error) {
                    // Without this, a synchronous failure would error only the writable
                    // side and leave the readable side of a transform pending forever.
                    if (options[kDestroyOnSyncError]) destroy(streamWritable, error);

                    throw error;
                }

                return undefined;
            },

            abort(reason) {
                destroy(streamWritable, reason);
            },

            close() {
                if (closed === undefined && !streamWritable.writableEnded) {
                    closed = withResolvers();
                    streamWritable.end();

                    return closed.promise;
                }

                controller = undefined;

                return PromiseResolve();
            },
        },
        strategy,
    );
}

export function newReadableStreamFromStreamReadable(
    streamReadable: any,
    options: any = {},
): ReadableStream {
    if (typeof streamReadable?._readableState !== 'object') {
        throw invalidArgType('streamReadable', 'an instance of stream.Readable', streamReadable);
    }

    validateObject(options, 'options');

    let controller: any;
    let canceled = false;
    let strategy: QueuingStrategy | undefined;

    const underlyingSource: UnderlyingDefaultSource = {
        start(readableController) {
            controller = readableController;
        },
        cancel(reason) {
            canceled = true;
            destroy(streamReadable, reason);
        },
    };

    const readable = isReadable(streamReadable);
    const objectMode = streamReadable.readableObjectMode;

    if (readable) {
        underlyingSource.pull = () => {
            streamReadable.resume();
        };

        const highWaterMark = streamReadable.readableHighWaterMark;
        const Strategy = objectMode ? CountQueuingStrategy : ByteLengthQueuingStrategy;
        strategy = (options as { strategy?: QueuingStrategy }).strategy;
        strategy ??= new Strategy({ highWaterMark });
    }

    const readableStream = new ReadableStream(underlyingSource, strategy);

    // The readable side completes without waiting for a half-open writable side.
    const cleanup = finished(streamReadable, { writable: false }, (failure: unknown) => {
        const error = handleKnownInternalErrors(failure);

        cleanup();
        streamReadable.on('error', noop);

        if (canceled) return;

        canceled = true;

        if (error) controller.error(error);
        else controller.close();
    });

    if (readable) {
        streamReadable.pause();
        streamReadable.on('data', (chunk: any) => {
            if (canceled) return;

            // Copy Buffers so the web chunk does not share the Buffer pool.
            if (!objectMode && chunk instanceof Uint8Array) chunk = new Uint8Array(chunk);

            controller.enqueue(chunk);

            if (controller.desiredSize <= 0) streamReadable.pause();
        });
    }

    return readableStream;
}

export function newReadableWritablePairFromDuplex(
    duplex: any,
    options: any = {},
): { readable: ReadableStream; writable: WritableStream } {
    if (typeof duplex?._writableState !== 'object' || typeof duplex?._readableState !== 'object') {
        throw invalidArgType('duplex', 'an instance of stream.Duplex', duplex);
    }

    validateObject(options, 'options');

    if (isDestroyed(duplex)) {
        const writable = new WritableStream();
        const readable = new ReadableStream();
        writable.close();
        readable.cancel();

        return { readable, writable };
    }

    const writableOptions = {
        [kValidateChunk]: options[kValidateChunk],
        [kDestroyOnSyncError]: options[kDestroyOnSyncError],
    };

    const writable = isWritable(duplex)
        ? newWritableStreamFromStreamWritable(duplex, writableOptions)
        : new WritableStream();

    if (!isWritable(duplex)) writable.close();

    const readable = isReadable(duplex)
        ? newReadableStreamFromStreamReadable(duplex)
        : new ReadableStream();

    if (!isReadable(duplex)) readable.cancel();

    return { writable, readable };
}
