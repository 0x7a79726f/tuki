// Stream algorithms for trusted extensions, such as Blob, Fetch, and future HTTP bodies.
//
// Only extensions that the streams extension grants can import this module. Functions load
// the algorithms on first use, so importing it costs nothing at bootstrap. Native handles
// come from `tuki_streams::native::readable_handle()` and `writable_handle()` in Rust.
import { lazyModule } from 'tuki:core/lazy';
import {
    ReadableStream,
    TransformStream,
    WritableStream,
    isReadableStream,
    isWritableStream,
    transformStreamRecord,
    algorithms,
    readableStreamRecord,
    defaultReaderRecord,
    writableStreamRecord,
    writerRecord,
} from 'tuki:streams/interfaces';

import type {
    ReadableStreamDefaultReader,
    WritableStreamDefaultWriter,
} from 'tuki:streams/interfaces';

type Internal = (typeof import('tuki:streams/algorithms'))['internal'];

const loadAlgorithms =
    lazyModule<typeof import('tuki:streams/algorithms')>('tuki:streams/algorithms');
let internalCache: Internal | undefined;

function internal(): Internal {
    internalCache ??= loadAlgorithms().internal;

    return internalCache;
}

export { ReadableStream, WritableStream, TransformStream, isReadableStream, isWritableStream };

/** Create a readable byte stream over a native source handle. */
export function createNativeReadableStream(handle: unknown, onFinish?: () => void): ReadableStream {
    return internal().createNativeReadableStream(handle, onFinish);
}

/** Abort a native stream even when its reader is locked, preserving the JS reason. */
export function abortNativeReadableStream(stream: ReadableStream, reason: unknown): void {
    internal().abortNativeReadableStream(stream, reason);
}

/** Create a writable stream over a native sink handle. */
export function createNativeWritableStream(
    handle: unknown,
    highWaterMark?: number,
): WritableStream {
    return internal().createNativeWritableStream(handle, highWaterMark);
}

/** Create a readable byte stream that yields `bytes` once, without copying them. */
export function createBytesReadableStream(bytes: Uint8Array): ReadableStream {
    return internal().createBytesReadableStream(bytes);
}

/** ReadableStream.from() without argument conversion. */
export function createReadableStreamFromIterable(iterable: unknown): ReadableStream {
    return internal().createReadableStreamFromIterable(iterable);
}

/**
 * Create a TransformStream with internal algorithms. `transform` receives each chunk and the
 * controller record, which `enqueue()` and `error()` accept.
 */
export function createTransformStream(
    transform: (chunk: unknown, controller: object) => unknown,
    flush?: (controller: object) => unknown,
    cancel?: (reason: unknown) => unknown,
): TransformStream {
    return internal().createTransformStream(transform, flush, cancel).object;
}

export function enqueue(controller: object, chunk: unknown): void {
    internal().transformControllerEnqueue(controller, chunk);
}

export function error(controller: object, reason: unknown): void {
    internal().transformControllerError(controller, reason);
}

export function isReadableStreamDisturbed(stream: ReadableStream): boolean {
    return internal().isReadableStreamDisturbed(stream);
}

export function isReadableStreamLocked(stream: ReadableStream): boolean {
    return internal().isReadableStreamLocked(stream);
}

export function isReadableStreamErrored(stream: ReadableStream): boolean {
    return internal().isReadableStreamErrored(stream);
}

export function isReadableStreamClosed(stream: ReadableStream): boolean {
    return internal().isReadableStreamClosed(stream);
}

export function readableStreamStoredError(stream: ReadableStream): unknown {
    return internal().readableStreamStoredError(stream);
}

/** The native source handle of a stream from `createNativeReadableStream()`. */
export function readableStreamNativeHandle(stream: ReadableStream): unknown {
    return internal().readableStreamNativeHandle(stream);
}

export function cancelReadableStream(stream: ReadableStream, reason: unknown): Promise<undefined> {
    return internal().cancelReadableStream(stream, reason);
}

/** Pipe an unlocked stream into a TransformStream and return its readable side. */
export function pipeThroughTransform(
    stream: ReadableStream,
    transform: TransformStream,
): ReadableStream {
    return internal().pipeThroughTransform(stream, transform);
}

/**
 * Tee a stream. Other specifications clone the chunks of the second branch, which is the
 * default here.
 */
export function teeReadableStream(
    stream: ReadableStream,
    cloneForBranch2 = true,
): [ReadableStream, ReadableStream] {
    return internal().teeReadableStream(stream, cloneForBranch2);
}

/**
 * Read every chunk of an unlocked stream of Uint8Array chunks into one Uint8Array, then run
 * `successSteps` or `failureSteps`. The stream stays locked, and the result may be a view of
 * a larger buffer.
 */
export function readAllBytes(
    stream: ReadableStream,
    successSteps: (bytes: Uint8Array) => void,
    failureSteps: (error: unknown) => void,
): void {
    internal().readAllBytes(stream, successSteps, failureSteps);
}

/** The readable side of a TransformStream, without calling its prototype getter. */
export function transformReadable(stream: TransformStream): ReadableStream {
    return transformStreamRecord(stream).readable.object;
}

/** The writable side of a TransformStream, without calling its prototype getter. */
export function transformWritable(stream: TransformStream): WritableStream {
    return transformStreamRecord(stream).writable.object;
}

/** Pipe between trusted streams without invoking user-overridable prototype methods. */
export function pipeReadableToWritable(
    source: ReadableStream,
    destination: WritableStream,
    signal?: import('tuki:events/interfaces').AbortSignal,
): Promise<undefined> {
    return internal().pipeReadableToWritable(source, destination, signal);
}

/** Observe completion without acquiring a reader or writer lock. */
export function streamClosedPromise(stream: ReadableStream | WritableStream): Promise<undefined> {
    return internal().streamClosedPromise(stream);
}

/** Default reader operations for trusted callers, independent of public prototypes. */
export function acquireDefaultReader(stream: ReadableStream): ReadableStreamDefaultReader {
    return algorithms().publicGetReader(readableStreamRecord(stream), undefined);
}

export function readDefaultReader(reader: ReadableStreamDefaultReader) {
    return algorithms().defaultReaderReadPublic(defaultReaderRecord(reader));
}

export function cancelDefaultReader(reader: ReadableStreamDefaultReader, reason?: unknown) {
    return algorithms().readerCancel(defaultReaderRecord(reader), reason);
}

export function releaseDefaultReader(reader: ReadableStreamDefaultReader): void {
    algorithms().defaultReaderReleaseLock(defaultReaderRecord(reader));
}

/** Writer operations for trusted callers, independent of public prototypes. */
export function acquireWriter(stream: WritableStream): WritableStreamDefaultWriter {
    return algorithms().acquireWriterObject(writableStreamRecord(stream));
}

export function writeWriter(writer: WritableStreamDefaultWriter, chunk: unknown) {
    return algorithms().writerWritePublic(writerRecord(writer), chunk);
}

export function closeWriter(writer: WritableStreamDefaultWriter) {
    return algorithms().writerClosePublic(writerRecord(writer));
}

export function abortWriter(writer: WritableStreamDefaultWriter, reason?: unknown) {
    return algorithms().writerAbortPublic(writerRecord(writer), reason);
}

export function releaseWriter(writer: WritableStreamDefaultWriter): void {
    algorithms().writerReleaseLockPublic(writerRecord(writer));
}
