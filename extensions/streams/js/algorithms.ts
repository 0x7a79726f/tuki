// The algorithms of the Streams Standard: https://streams.spec.whatwg.org/
//
// Interface members load this module on first use, after user code has run, so its
// top-level code uses only primordials. The algorithms operate on records that hold the
// internal slots of each object. A record's `object` is the interface object, which user
// callbacks receive. The step comments follow the specification.
//
// Internal algorithms avoid promises where the specification does not observe them: read
// requests are records with steps rather than promise reactions, user callbacks are stored
// with their `this` value instead of being wrapped in closures, and queues avoid shifting
// arrays.
import { primordials } from 'tuki:core/primordials';
import { queueMicrotask } from 'tuki:core/microtasks';
import { isObject, requiredArguments } from 'tuki:webidl/interfaces';
import {
    createDictionaryConverter,
    ENFORCE_RANGE,
    toArrayBufferView,
    toBoolean,
    toEnum,
    toObject,
    toUnrestrictedDouble,
    toUnsignedLongLong,
} from 'tuki:webidl/conversions';
import { createAbortSignal, isAbortSignal } from 'tuki:events/interfaces';
import {
    abortReason,
    addAbortAlgorithm,
    isAborted,
    removeAbortAlgorithm,
    signalAbort,
} from 'tuki:events/algorithms';
import {
    ReadableByteStreamController,
    ReadableStream,
    ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest,
    ReadableStreamDefaultController,
    ReadableStreamDefaultReader,
    TransformStream,
    TransformStreamDefaultController,
    WritableStream,
    WritableStreamDefaultController,
    WritableStreamDefaultWriter,
    createObject,
    isReadableStream,
    isWritableStream,
    readableStreamRecord,
    transformStreamRecord,
    writableStreamRecord,
} from 'tuki:streams/interfaces';
import {
    cloneChunk,
    nativePipe,
    nativePipeControl,
    nativePipeStop,
    nativeSinkAbort,
    nativeSinkClose,
    nativeSinkWrite,
    nativeSourceCancel,
    nativeSourceRead,
    nativeSourceReadInto,
} from 'tuki:streams/ops';

const {
    ArrayBuffer,
    ArrayBufferByteLength,
    ArrayBufferDetached,
    ArrayBufferIsView,
    ArrayBufferPrototypeSlice,
    ArrayBufferPrototypeTransfer,
    ArrayPrototypeSlice,
    DataView,
    DataViewBuffer,
    DataViewByteLength,
    DataViewByteOffset,
    MathMin,
    NumberIsNaN,
    ObjectFreeze,
    Promise,
    PromisePrototypeThen,
    PromiseReject,
    PromiseResolve,
    PromiseWithResolvers,
    RangeError,
    ReflectApply,
    SymbolAsyncIterator,
    SymbolIterator,
    TypeError,
    TypedArrayBuffer,
    TypedArrayByteLength,
    TypedArrayByteOffset,
    TypedArrayConstructors,
    TypedArraySet,
    TypedArrayTag,
    Uint8Array,
} = primordials;

// Readable stream states.
const READABLE = 0;
const CLOSED = 1;
const ERRORED = 2;

// Writable stream states.
const WRITABLE = 0;
const WS_CLOSED = 1;
const ERRORING = 2;
const WS_ERRORED = 3;

// Promise states for the promises whose state the algorithms inspect.
const PENDING = 0;
const FULFILLED = 1;
const REJECTED = 2;

// Reader types of pull-into descriptors.
const READER_DEFAULT = 0;
const READER_BYOB = 1;
const READER_NONE = 2;

// The close sentinel of a writable stream controller's queue.
const CLOSE_SENTINEL = ObjectFreeze({ __proto__: null });

function noop(): void {}

// A FIFO queue of values with optional sizes. It advances a head index instead of shifting,
// and compacts once the consumed prefix dominates.
class Queue {
    values: any[] = [];
    sizes: number[] | undefined = undefined;
    head = 0;

    get length(): number {
        return this.values.length - this.head;
    }

    push(value: any): void {
        this.values[this.values.length] = value;
    }

    pushWithSize(value: any, size: number): void {
        this.sizes ??= [];
        this.sizes[this.values.length] = size;
        this.values[this.values.length] = value;
    }

    peek(): any {
        return this.values[this.head];
    }

    peekSize(): number {
        return this.sizes === undefined ? 1 : this.sizes[this.head];
    }

    last(): any {
        return this.values[this.values.length - 1];
    }

    shift(): any {
        const head = this.head;
        const value = this.values[head];

        this.values[head] = undefined;
        this.head = head + 1;

        if (this.head === this.values.length) {
            this.values.length = 0;
            this.head = 0;

            if (this.sizes !== undefined) {
                this.sizes.length = 0;
            }
        } else if (this.head > 1024 && this.head * 2 > this.values.length) {
            this.values = ArrayPrototypeSlice(this.values, this.head);

            if (this.sizes !== undefined) {
                this.sizes = ArrayPrototypeSlice(this.sizes, this.head);
            }

            this.head = 0;
        }

        return value;
    }

    clear(): void {
        this.values = [];
        this.sizes = undefined;
        this.head = 0;
    }
}

// Promises

interface Deferred {
    promise: Promise<any>;
    resolve: (value?: any) => void;
    reject: (reason?: any) => void;
}

function newPromise(): Deferred {
    return PromiseWithResolvers();
}

// Web IDL resolves a new promise with the value. For promises and thenables this adopts
// them through extra jobs, which PromiseResolve() would skip by returning the same promise.
// Primitives settle identically either way, so they take the cheaper path.
function promiseResolvedWith(value?: unknown): Promise<any> {
    if (!isObject(value)) {
        return PromiseResolve(value);
    }

    const deferred = PromiseWithResolvers();

    deferred.resolve(value);

    return deferred.promise;
}

function promiseRejectedWith(reason: unknown): Promise<any> {
    return PromiseReject(reason);
}

// Reactions passed here must not throw. Both handlers are always present, so the derived
// promise never reports an unhandled rejection.
function uponPromise(
    promise: Promise<any>,
    onFulfilled: (value: any) => any,
    onRejected: (reason: any) => any,
): void {
    PromisePrototypeThen(promise, onFulfilled, onRejected);
}

function uponFulfillment(promise: Promise<any>, onFulfilled: (value: any) => any): void {
    PromisePrototypeThen(promise, onFulfilled, noop);
}

function uponRejection(promise: Promise<any>, onRejected: (reason: any) => any): void {
    PromisePrototypeThen(promise, undefined, onRejected);
}

function transformPromiseWith(
    promise: Promise<any>,
    onFulfilled?: (value: any) => any,
    onRejected?: (reason: any) => any,
): Promise<any> {
    return PromisePrototypeThen(promise, onFulfilled, onRejected);
}

function setPromiseIsHandledToTrue(promise: Promise<any>): void {
    PromisePrototypeThen(promise, undefined, noop);
}

const resolvedPromise = (): Promise<undefined> => promiseResolvedWith(undefined);

// Callbacks

// https://webidl.spec.whatwg.org/#invoke-a-callback-function with a Promise return type:
// exceptions become rejected promises.
function invokePromiseCallback(method: Function, thisValue: unknown, argument: unknown) {
    try {
        return promiseResolvedWith(ReflectApply(method, thisValue, [argument]));
    } catch (error) {
        return promiseRejectedWith(error);
    }
}

function invokePromiseCallback2(
    method: Function,
    thisValue: unknown,
    first: unknown,
    second: unknown,
) {
    try {
        return promiseResolvedWith(ReflectApply(method, thisValue, [first, second]));
    } catch (error) {
        return promiseRejectedWith(error);
    }
}

function toCallback(value: unknown, context: string): Function {
    if (typeof value !== 'function') {
        throw new TypeError(`${context} is not a function`);
    }

    return value;
}

// Dictionaries, converted in lexicographic member order.

const toAny = (value: unknown) => value;

const toUnderlyingSource = createDictionaryConverter<any>('UnderlyingSource', [
    {
        key: 'autoAllocateChunkSize',
        converter: (value, context) => toUnsignedLongLong(value, context, ENFORCE_RANGE),
    },
    { key: 'cancel', converter: toCallback },
    { key: 'pull', converter: toCallback },
    { key: 'start', converter: toCallback },
    {
        key: 'type',
        converter: (value, context) => toEnum(value, ['bytes'], 'ReadableStreamType', context),
    },
]);

const toUnderlyingSink = createDictionaryConverter<any>('UnderlyingSink', [
    { key: 'abort', converter: toCallback },
    { key: 'close', converter: toCallback },
    { key: 'start', converter: toCallback },
    { key: 'type', converter: toAny },
    { key: 'write', converter: toCallback },
]);

const toTransformer = createDictionaryConverter<any>('Transformer', [
    { key: 'cancel', converter: toCallback },
    { key: 'flush', converter: toCallback },
    { key: 'readableType', converter: toAny },
    { key: 'start', converter: toCallback },
    { key: 'transform', converter: toCallback },
    { key: 'writableType', converter: toAny },
]);

const toQueuingStrategy = createDictionaryConverter<any>('QueuingStrategy', [
    { key: 'highWaterMark', converter: toUnrestrictedDouble },
    { key: 'size', converter: toCallback },
]);

const toQueuingStrategyInit = createDictionaryConverter<any>('QueuingStrategyInit', [
    { key: 'highWaterMark', converter: toUnrestrictedDouble, required: true },
]);

const toGetReaderOptions = createDictionaryConverter<any>('ReadableStreamGetReaderOptions', [
    {
        key: 'mode',
        converter: (value, context) => toEnum(value, ['byob'], 'ReadableStreamReaderMode', context),
    },
]);

const toIteratorOptions = createDictionaryConverter<any>('ReadableStreamIteratorOptions', [
    { key: 'preventCancel', converter: toBoolean, defaultValue: false },
]);

const toBYOBReadOptions = createDictionaryConverter<any>('ReadableStreamBYOBReaderReadOptions', [
    {
        key: 'min',
        converter: (value, context) => toUnsignedLongLong(value, context, ENFORCE_RANGE),
        defaultValue: 1,
    },
]);

function toAbortSignal(value: unknown, context: string): AbortSignal {
    if (!isAbortSignal(value)) {
        throw new TypeError(`${context} is not an AbortSignal`);
    }

    return value as AbortSignal;
}

const toPipeOptions = createDictionaryConverter<any>('StreamPipeOptions', [
    { key: 'preventAbort', converter: toBoolean, defaultValue: false },
    { key: 'preventCancel', converter: toBoolean, defaultValue: false },
    { key: 'preventClose', converter: toBoolean, defaultValue: false },
    { key: 'signal', converter: toAbortSignal },
]);

function toReadableStreamObject(value: unknown, context: string): any {
    if (!isReadableStream(value)) {
        throw new TypeError(`${context} is not a ReadableStream`);
    }

    return value;
}

function toWritableStreamObject(value: unknown, context: string): any {
    if (!isWritableStream(value)) {
        throw new TypeError(`${context} is not a WritableStream`);
    }

    return value;
}

const toReadableWritablePair = createDictionaryConverter<any>('ReadableWritablePair', [
    { key: 'readable', converter: toReadableStreamObject, required: true },
    { key: 'writable', converter: toWritableStreamObject, required: true },
]);

// https://streams.spec.whatwg.org/#qs-api
function convertQueuingStrategyInit(present: number, init: unknown, name: string): number {
    requiredArguments(present, 1, `Failed to construct '${name}'`);

    return toQueuingStrategyInit(init, `Failed to construct '${name}': init`).highWaterMark;
}

// https://streams.spec.whatwg.org/#validate-and-normalize-high-water-mark
function extractHighWaterMark(strategy: any, defaultHWM: number): number {
    if (strategy.highWaterMark === undefined) {
        return defaultHWM;
    }

    const highWaterMark = strategy.highWaterMark;

    if (NumberIsNaN(highWaterMark) || highWaterMark < 0) {
        throw new RangeError('Invalid highWaterMark');
    }

    return highWaterMark;
}

// The size algorithm is undefined when every chunk counts as one, which needs no call.
function extractSizeAlgorithm(strategy: any): Function | undefined {
    return strategy.size;
}

function callSizeAlgorithm(size: Function | undefined, chunk: unknown): number {
    if (size === undefined) {
        return 1;
    }

    return toUnrestrictedDouble(ReflectApply(size, undefined, [chunk]));
}

// Buffers

function isDetached(buffer: ArrayBuffer): boolean {
    return ArrayBufferDetached(buffer);
}

// https://streams.spec.whatwg.org/#transfer-array-buffer
function transferArrayBuffer(buffer: ArrayBuffer): ArrayBuffer {
    return ArrayBufferPrototypeTransfer(buffer);
}

// https://streams.spec.whatwg.org/#can-transfer-array-buffer
// A buffer with a detach key, such as WebAssembly memory, fails when transferred. The
// callers report that failure as a TypeError, as they report a false result.
function canTransferArrayBuffer(buffer: ArrayBuffer): boolean {
    return !isDetached(buffer);
}

interface ViewInfo {
    buffer: ArrayBuffer;
    byteOffset: number;
    byteLength: number;
    constructor: any;
    elementSize: number;
}

// Reads a view's slots through intrinsic getters. The constructor comes from the view's
// type, never from its mutable `constructor` property.
function viewInfo(view: ArrayBufferView): ViewInfo {
    const tag = TypedArrayTag(view);

    if (tag === undefined) {
        return {
            buffer: DataViewBuffer(view as DataView),
            byteOffset: DataViewByteOffset(view as DataView),
            byteLength: DataViewByteLength(view as DataView),
            constructor: DataView,
            elementSize: 1,
        };
    }

    const constructor = TypedArrayConstructors[tag];

    return {
        buffer: TypedArrayBuffer(view),
        byteOffset: TypedArrayByteOffset(view),
        byteLength: TypedArrayByteLength(view),
        constructor,
        elementSize: constructor.BYTES_PER_ELEMENT,
    };
}

function viewBuffer(view: ArrayBufferView): ArrayBuffer {
    return TypedArrayTag(view) === undefined
        ? DataViewBuffer(view as DataView)
        : TypedArrayBuffer(view);
}

// https://streams.spec.whatwg.org/#abstract-opdef-cloneasuint8array
function cloneAsUint8Array(view: ArrayBufferView): Uint8Array {
    const info = viewInfo(view);
    const buffer = ArrayBufferPrototypeSlice(
        info.buffer,
        info.byteOffset,
        info.byteOffset + info.byteLength,
    );

    return new Uint8Array(buffer);
}

function copyDataBlockBytes(
    destination: ArrayBuffer,
    destinationOffset: number,
    source: ArrayBuffer,
    sourceOffset: number,
    length: number,
): void {
    TypedArraySet(
        new Uint8Array(destination, destinationOffset, length),
        new Uint8Array(source, sourceOffset, length),
    );
}

// https://streams.spec.whatwg.org/#is-non-negative-number
function isNonNegativeNumber(value: unknown): boolean {
    return typeof value === 'number' && !NumberIsNaN(value) && value >= 0;
}

// https://streams.spec.whatwg.org/#enqueue-value-with-size
function enqueueValueWithSize(container: any, value: unknown, size: number): void {
    if (!isNonNegativeNumber(size) || size === Infinity) {
        throw new RangeError('The chunk size must be a finite, non-negative number');
    }

    if (container.queue.sizes === undefined && size === 1) {
        container.queue.push(value);
    } else {
        // Fill in the sizes of chunks that were queued with the default size.
        if (container.queue.sizes === undefined) {
            const sizes: number[] = [];

            for (let index = 0; index < container.queue.values.length; index++) {
                sizes[index] = 1;
            }

            container.queue.sizes = sizes;
        }

        container.queue.pushWithSize(value, size);
    }

    container.queueTotalSize += size;
}

// https://streams.spec.whatwg.org/#dequeue-value
function dequeueValue(container: any): any {
    const size = container.queue.peekSize();
    const value = container.queue.shift();

    container.queueTotalSize -= size;

    if (container.queueTotalSize < 0) {
        container.queueTotalSize = 0;
    }

    return value;
}

// https://streams.spec.whatwg.org/#reset-queue
function resetQueue(container: any): void {
    container.queue.clear();
    container.queueTotalSize = 0;
}

// Read requests. Public reads use this prototype so that each read allocates one record.

const promiseReadRequest = {
    __proto__: null,
    chunkSteps(this: any, chunk: unknown) {
        this.resolve({ value: chunk, done: false });
    },
    closeSteps(this: any) {
        this.resolve({ value: undefined, done: true });
    },
    errorSteps(this: any, error: unknown) {
        this.reject(error);
    },
};

const promiseReadIntoRequest = {
    __proto__: null,
    chunkSteps(this: any, chunk: unknown) {
        this.resolve({ value: chunk, done: false });
    },
    closeSteps(this: any, chunk: unknown) {
        this.resolve({ value: chunk, done: true });
    },
    errorSteps(this: any, error: unknown) {
        this.reject(error);
    },
};

function createPromiseRequest(prototype: object): { request: any; promise: Promise<any> } {
    const { promise, resolve, reject } = newPromise();

    return { request: { __proto__: prototype, resolve, reject }, promise };
}

// ReadableStream

function createStreamRecord(): any {
    return {
        object: undefined,
        state: READABLE,
        reader: undefined,
        storedError: undefined,
        disturbed: false,
        controller: undefined,
        // The native source handle of a stream that `createNativeReadableStream()` created.
        native: undefined,
    };
}

// https://streams.spec.whatwg.org/#rs-constructor
function constructReadableStream(
    object: ReadableStream,
    present: number,
    underlyingSource: unknown,
    strategy: unknown,
): any {
    const context = "Failed to construct 'ReadableStream'";

    // `optional object underlyingSource`.
    if (present > 0 && underlyingSource !== undefined && !isObject(underlyingSource)) {
        throw new TypeError(`${context}: underlyingSource is not an object`);
    }

    const strategyDict = toQueuingStrategy(strategy, `${context}: strategy`);

    // 1. If underlyingSource is missing, set it to null.
    if (underlyingSource === undefined) {
        underlyingSource = null;
    }

    // 2. Let underlyingSourceDict be underlyingSource, converted to an UnderlyingSource.
    const sourceDict = toUnderlyingSource(underlyingSource, `${context}: underlyingSource`);

    // 3. Perform ! InitializeReadableStream(this).
    const stream = createStreamRecord();

    stream.object = object;

    // 4. If underlyingSourceDict["type"] is "bytes":
    if (sourceDict.type === 'bytes') {
        if (strategyDict.size !== undefined) {
            throw new RangeError('The strategy for a byte stream cannot have a size function');
        }

        const highWaterMark = extractHighWaterMark(strategyDict, 0);

        setUpByteControllerFromUnderlyingSource(
            stream,
            underlyingSource,
            sourceDict,
            highWaterMark,
        );
    } else {
        const sizeAlgorithm = extractSizeAlgorithm(strategyDict);
        const highWaterMark = extractHighWaterMark(strategyDict, 1);

        setUpDefaultControllerFromUnderlyingSource(
            stream,
            underlyingSource,
            sourceDict,
            highWaterMark,
            sizeAlgorithm,
        );
    }

    return stream;
}

// https://streams.spec.whatwg.org/#is-readable-stream-locked
function isReadableStreamLocked(stream: any): boolean {
    return stream.reader !== undefined;
}

// https://streams.spec.whatwg.org/#readable-stream-cancel
function readableStreamCancel(stream: any, reason: unknown): Promise<undefined> {
    stream.disturbed = true;

    if (stream.state === CLOSED) {
        return resolvedPromise();
    }

    if (stream.state === ERRORED) {
        return promiseRejectedWith(stream.storedError);
    }

    readableStreamClose(stream);

    const reader = stream.reader;

    if (reader !== undefined && reader.byob) {
        const requests = reader.readIntoRequests;

        reader.readIntoRequests = new Queue();

        while (requests.length > 0) {
            requests.shift().closeSteps(undefined);
        }
    }

    const sourceCancelPromise = stream.controller.cancelSteps(stream.controller, reason);

    return transformPromiseWith(sourceCancelPromise, noop);
}

// https://streams.spec.whatwg.org/#readable-stream-close
function readableStreamClose(stream: any): void {
    stream.state = CLOSED;
    stream.completion?.resolve(undefined);
    finishNativeReadableStream(stream);

    const reader = stream.reader;

    if (reader === undefined) {
        return;
    }

    resolveReaderClosed(reader);

    if (!reader.byob) {
        const requests = reader.readRequests;

        reader.readRequests = new Queue();

        while (requests.length > 0) {
            requests.shift().closeSteps();
        }
    }
}

// https://streams.spec.whatwg.org/#readable-stream-error
function readableStreamError(stream: any, error: unknown): void {
    stream.state = ERRORED;
    stream.storedError = error;
    stream.completion?.reject(error);
    finishNativeReadableStream(stream);

    const reader = stream.reader;

    if (reader === undefined) {
        return;
    }

    rejectReaderClosed(reader, error);

    if (reader.byob) {
        readableStreamBYOBReaderErrorReadIntoRequests(reader, error);
    } else {
        readableStreamDefaultReaderErrorReadRequests(reader, error);
    }
}

// https://streams.spec.whatwg.org/#readable-stream-add-read-request
function readableStreamAddReadRequest(stream: any, readRequest: any): void {
    stream.reader.readRequests.push(readRequest);
}

// https://streams.spec.whatwg.org/#readable-stream-add-read-into-request
function readableStreamAddReadIntoRequest(stream: any, readIntoRequest: any): void {
    stream.reader.readIntoRequests.push(readIntoRequest);
}

// https://streams.spec.whatwg.org/#readable-stream-fulfill-read-request
function readableStreamFulfillReadRequest(stream: any, chunk: unknown, done: boolean): void {
    const reader = stream.reader;
    const readRequest = reader.readRequests.shift();

    if (done) {
        readRequest.closeSteps();
    } else {
        readRequest.chunkSteps(chunk);
    }
}

// https://streams.spec.whatwg.org/#readable-stream-fulfill-read-into-request
function readableStreamFulfillReadIntoRequest(stream: any, chunk: unknown, done: boolean): void {
    const reader = stream.reader;
    const readIntoRequest = reader.readIntoRequests.shift();

    if (done) {
        readIntoRequest.closeSteps(chunk);
    } else {
        readIntoRequest.chunkSteps(chunk);
    }
}

// https://streams.spec.whatwg.org/#readable-stream-get-num-read-requests
function readableStreamGetNumReadRequests(stream: any): number {
    return stream.reader.readRequests.length;
}

function readableStreamGetNumReadIntoRequests(stream: any): number {
    return stream.reader.readIntoRequests.length;
}

// https://streams.spec.whatwg.org/#readable-stream-has-default-reader
function readableStreamHasDefaultReader(stream: any): boolean {
    const reader = stream.reader;

    return reader !== undefined && !reader.byob;
}

function readableStreamHasBYOBReader(stream: any): boolean {
    const reader = stream.reader;

    return reader !== undefined && reader.byob;
}

// Readers

function resolveReaderClosed(reader: any): void {
    if (reader.closedResolve === undefined) {
        return;
    }

    reader.closedResolve(undefined);
    reader.closedResolve = undefined;
    reader.closedReject = undefined;
}

function rejectReaderClosed(reader: any, error: unknown): void {
    if (reader.closedReject === undefined) {
        return;
    }

    reader.closedReject(error);
    setPromiseIsHandledToTrue(reader.closedPromise);
    reader.closedResolve = undefined;
    reader.closedReject = undefined;
}

// https://streams.spec.whatwg.org/#readable-stream-reader-generic-initialize
function readerGenericInitialize(reader: any, stream: any): void {
    reader.stream = stream;
    stream.reader = reader;

    if (stream.state === READABLE) {
        const deferred = newPromise();

        reader.closedPromise = deferred.promise;
        reader.closedResolve = deferred.resolve;
        reader.closedReject = deferred.reject;
    } else if (stream.state === CLOSED) {
        reader.closedPromise = resolvedPromise();
    } else {
        reader.closedPromise = promiseRejectedWith(stream.storedError);
        setPromiseIsHandledToTrue(reader.closedPromise);
    }
}

// https://streams.spec.whatwg.org/#readable-stream-reader-generic-cancel
function readerGenericCancel(reader: any, reason: unknown): Promise<undefined> {
    return readableStreamCancel(reader.stream, reason);
}

// https://streams.spec.whatwg.org/#readable-stream-reader-generic-release
function readerGenericRelease(reader: any): void {
    const stream = reader.stream;
    const error = new TypeError('The reader was released');

    if (stream.state === READABLE) {
        rejectReaderClosed(reader, error);
    } else {
        reader.closedPromise = promiseRejectedWith(error);
        setPromiseIsHandledToTrue(reader.closedPromise);
    }

    stream.controller.releaseSteps(stream.controller);
    stream.reader = undefined;
    reader.stream = undefined;
}

function createDefaultReaderRecord(): any {
    return {
        object: undefined,
        byob: false,
        stream: undefined,
        closedPromise: undefined,
        closedResolve: undefined,
        closedReject: undefined,
        readRequests: new Queue(),
    };
}

function createBYOBReaderRecord(): any {
    return {
        object: undefined,
        byob: true,
        stream: undefined,
        closedPromise: undefined,
        closedResolve: undefined,
        closedReject: undefined,
        readIntoRequests: new Queue(),
    };
}

// https://streams.spec.whatwg.org/#set-up-readable-stream-default-reader
function setUpDefaultReader(reader: any, stream: any): void {
    if (isReadableStreamLocked(stream)) {
        throw new TypeError('The stream is locked to a reader');
    }

    readerGenericInitialize(reader, stream);
    reader.readRequests = new Queue();
}

// https://streams.spec.whatwg.org/#set-up-readable-stream-byob-reader
function setUpBYOBReader(reader: any, stream: any): void {
    if (isReadableStreamLocked(stream)) {
        throw new TypeError('The stream is locked to a reader');
    }

    if (!stream.controller.byte) {
        throw new TypeError('A BYOB reader requires a readable byte stream');
    }

    readerGenericInitialize(reader, stream);
    reader.readIntoRequests = new Queue();
}

function constructDefaultReader(object: any, present: number, stream: unknown): any {
    requiredArguments(present, 1, "Failed to construct 'ReadableStreamDefaultReader'");

    const streamRecord = readableStreamArgument(stream, 'ReadableStreamDefaultReader');
    const reader = createDefaultReaderRecord();

    reader.object = object;
    setUpDefaultReader(reader, streamRecord);

    return reader;
}

function constructBYOBReader(object: any, present: number, stream: unknown): any {
    requiredArguments(present, 1, "Failed to construct 'ReadableStreamBYOBReader'");

    const streamRecord = readableStreamArgument(stream, 'ReadableStreamBYOBReader');
    const reader = createBYOBReaderRecord();

    reader.object = object;
    setUpBYOBReader(reader, streamRecord);

    return reader;
}

function readableStreamArgument(stream: unknown, name: string): any {
    if (!isReadableStream(stream)) {
        throw new TypeError(`Failed to construct '${name}': stream is not a ReadableStream`);
    }

    return readableStreamRecord(stream);
}

// https://streams.spec.whatwg.org/#acquire-readable-stream-reader
function acquireDefaultReader(stream: any): any {
    const reader = createDefaultReaderRecord();

    setUpDefaultReader(reader, stream);

    return reader;
}

function acquireBYOBReader(stream: any): any {
    const reader = createBYOBReaderRecord();

    setUpBYOBReader(reader, stream);

    return reader;
}

function readerObject(reader: any): any {
    if (reader.object === undefined) {
        createObject(reader.byob ? ReadableStreamBYOBReader : ReadableStreamDefaultReader, reader);
    }

    return reader.object;
}

// https://streams.spec.whatwg.org/#readable-stream-default-reader-read
function readableStreamDefaultReaderRead(reader: any, readRequest: any): void {
    const stream = reader.stream;

    stream.disturbed = true;

    if (stream.state === CLOSED) {
        readRequest.closeSteps();
    } else if (stream.state === ERRORED) {
        readRequest.errorSteps(stream.storedError);
    } else {
        stream.controller.pullSteps(stream.controller, readRequest);
    }
}

// https://streams.spec.whatwg.org/#default-reader-read
function defaultReaderReadPublic(reader: any): Promise<any> {
    if (reader.stream === undefined) {
        return promiseRejectedWith(new TypeError('The reader has been released'));
    }

    const stream = reader.stream;
    const controller = stream.controller;

    // A chunk that is already queued needs no read request.
    if (
        stream.state === READABLE &&
        !controller.byte &&
        controller.queue.length > 0 &&
        reader.readRequests.length === 0
    ) {
        stream.disturbed = true;

        return promiseResolvedWith({ value: defaultControllerTakeChunk(controller), done: false });
    }

    const { request, promise } = createPromiseRequest(promiseReadRequest);

    readableStreamDefaultReaderRead(reader, request);

    return promise;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablestreamdefaultreadererrorreadrequests
function readableStreamDefaultReaderErrorReadRequests(reader: any, error: unknown): void {
    const requests = reader.readRequests;

    reader.readRequests = new Queue();

    while (requests.length > 0) {
        requests.shift().errorSteps(error);
    }
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablestreamdefaultreaderrelease
function readableStreamDefaultReaderRelease(reader: any): void {
    readerGenericRelease(reader);
    readableStreamDefaultReaderErrorReadRequests(reader, new TypeError('The reader was released'));
}

function defaultReaderReleaseLock(reader: any): void {
    if (reader.stream === undefined) {
        return;
    }

    readableStreamDefaultReaderRelease(reader);
}

function readerCancel(reader: any, reason: unknown): Promise<undefined> {
    if (reader.stream === undefined) {
        return promiseRejectedWith(new TypeError('The reader has been released'));
    }

    return readerGenericCancel(reader, reason);
}

// https://streams.spec.whatwg.org/#readable-stream-byob-reader-read
function readableStreamBYOBReaderRead(
    reader: any,
    view: ArrayBufferView,
    min: number,
    readIntoRequest: any,
): void {
    const stream = reader.stream;

    stream.disturbed = true;

    if (stream.state === ERRORED) {
        readIntoRequest.errorSteps(stream.storedError);
    } else {
        byteControllerPullInto(stream.controller, view, min, readIntoRequest);
    }
}

// https://streams.spec.whatwg.org/#byob-reader-read
function byobReaderReadPublic(
    reader: any,
    present: number,
    view: unknown,
    options: unknown,
): Promise<any> {
    const context = "Failed to execute 'read' on 'ReadableStreamBYOBReader'";

    requiredArguments(present, 1, context);

    const checkedView = toArrayBufferView(view, `${context}: view`);
    const readOptions = toBYOBReadOptions(options, `${context}: options`);
    const info = viewInfo(checkedView);

    if (info.byteLength === 0) {
        return promiseRejectedWith(new TypeError('The view must not be empty'));
    }

    if (ArrayBufferByteLength(info.buffer) === 0) {
        return promiseRejectedWith(new TypeError("The view's buffer must not be empty"));
    }

    if (isDetached(info.buffer)) {
        return promiseRejectedWith(new TypeError("The view's buffer is detached"));
    }

    const min = readOptions.min;

    if (min === 0) {
        return promiseRejectedWith(new TypeError('The minimum must be greater than zero'));
    }

    // DataView elements are bytes, so this is the view's length for every view type.
    const elementLength = info.byteLength / info.elementSize;

    if (min > elementLength) {
        return promiseRejectedWith(new RangeError("The minimum exceeds the view's length"));
    }

    if (reader.stream === undefined) {
        return promiseRejectedWith(new TypeError('The reader has been released'));
    }

    const { request, promise } = createPromiseRequest(promiseReadIntoRequest);

    readableStreamBYOBReaderRead(reader, checkedView, min, request);

    return promise;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablestreambyobreadererrorreadintorequests
function readableStreamBYOBReaderErrorReadIntoRequests(reader: any, error: unknown): void {
    const requests = reader.readIntoRequests;

    reader.readIntoRequests = new Queue();

    while (requests.length > 0) {
        requests.shift().errorSteps(error);
    }
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablestreambyobreaderrelease
function readableStreamBYOBReaderRelease(reader: any): void {
    readerGenericRelease(reader);
    readableStreamBYOBReaderErrorReadIntoRequests(reader, new TypeError('The reader was released'));
}

function byobReaderReleaseLock(reader: any): void {
    if (reader.stream === undefined) {
        return;
    }

    readableStreamBYOBReaderRelease(reader);
}

function readerRelease(reader: any): void {
    if (reader.byob) {
        readableStreamBYOBReaderRelease(reader);
    } else {
        readableStreamDefaultReaderRelease(reader);
    }
}

// ReadableStreamDefaultController

function createDefaultControllerRecord(): any {
    return {
        object: undefined,
        byte: false,
        stream: undefined,
        queue: new Queue(),
        queueTotalSize: 0,
        started: false,
        closeRequested: false,
        pullAgain: false,
        pulling: false,
        strategySizeAlgorithm: undefined,
        strategyHWM: 0,
        // Algorithms receive the controller. User algorithms read the callbacks and their
        // `this` value from it, and internal ones read `context`.
        pullAlgorithm: undefined,
        cancelAlgorithm: undefined,
        underlying: undefined,
        pullMethod: undefined,
        cancelMethod: undefined,
        startMethod: undefined,
        context: undefined,
        cancelSteps: defaultControllerCancelSteps,
        pullSteps: defaultControllerPullSteps,
        releaseSteps: noop,
    };
}

function controllerObject(controller: any): any {
    if (controller.object === undefined) {
        createObject(
            controller.byte ? ReadableByteStreamController : ReadableStreamDefaultController,
            controller,
        );
    }

    return controller.object;
}

function userPullAlgorithm(controller: any): Promise<undefined> {
    return invokePromiseCallback(controller.pullMethod, controller.underlying, controller.object);
}

function userCancelAlgorithm(controller: any, reason: unknown): Promise<undefined> {
    return invokePromiseCallback(controller.cancelMethod, controller.underlying, reason);
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-call-pull-if-needed
function defaultControllerCallPullIfNeeded(controller: any): void {
    if (!defaultControllerShouldCallPull(controller)) {
        return;
    }

    if (controller.pulling) {
        controller.pullAgain = true;

        return;
    }

    controller.pulling = true;

    const pullAlgorithm = controller.pullAlgorithm;

    if (pullAlgorithm === undefined) {
        // An absent pull method returns a promise resolved with undefined.
        uponFulfillment(resolvedPromise(), () => defaultControllerPullFulfilled(controller));

        return;
    }

    uponPromise(
        pullAlgorithm(controller),
        () => defaultControllerPullFulfilled(controller),
        (error) => defaultControllerError(controller, error),
    );
}

function defaultControllerPullFulfilled(controller: any): void {
    controller.pulling = false;

    if (controller.pullAgain) {
        controller.pullAgain = false;
        defaultControllerCallPullIfNeeded(controller);
    }
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-should-call-pull
function defaultControllerShouldCallPull(controller: any): boolean {
    const stream = controller.stream;

    if (!defaultControllerCanCloseOrEnqueue(controller)) {
        return false;
    }

    if (!controller.started) {
        return false;
    }

    if (isReadableStreamLocked(stream) && readableStreamGetNumReadRequests(stream) > 0) {
        return true;
    }

    return defaultControllerGetDesiredSize(controller) > 0;
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-clear-algorithms
function defaultControllerClearAlgorithms(controller: any): void {
    controller.pullAlgorithm = undefined;
    controller.cancelAlgorithm = undefined;
    controller.pullMethod = undefined;
    controller.cancelMethod = undefined;
    controller.strategySizeAlgorithm = undefined;
    controller.underlying = undefined;
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-close
function defaultControllerClose(controller: any): void {
    if (!defaultControllerCanCloseOrEnqueue(controller)) {
        return;
    }

    const stream = controller.stream;

    controller.closeRequested = true;

    if (controller.queue.length === 0) {
        defaultControllerClearAlgorithms(controller);
        readableStreamClose(stream);
    }
}

function defaultControllerClosePublic(controller: any): void {
    if (!defaultControllerCanCloseOrEnqueue(controller)) {
        throw new TypeError('The stream is not in a state that permits close');
    }

    defaultControllerClose(controller);
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-enqueue
function defaultControllerEnqueue(controller: any, chunk: unknown): void {
    if (!defaultControllerCanCloseOrEnqueue(controller)) {
        return;
    }

    const stream = controller.stream;

    if (isReadableStreamLocked(stream) && readableStreamGetNumReadRequests(stream) > 0) {
        readableStreamFulfillReadRequest(stream, chunk, false);
    } else {
        let chunkSize;

        try {
            chunkSize = callSizeAlgorithm(controller.strategySizeAlgorithm, chunk);
        } catch (error) {
            defaultControllerError(controller, error);
            throw error;
        }

        try {
            enqueueValueWithSize(controller, chunk, chunkSize);
        } catch (error) {
            defaultControllerError(controller, error);
            throw error;
        }
    }

    defaultControllerCallPullIfNeeded(controller);
}

function defaultControllerEnqueuePublic(controller: any, chunk: unknown): void {
    if (!defaultControllerCanCloseOrEnqueue(controller)) {
        throw new TypeError('The stream is not in a state that permits enqueue');
    }

    defaultControllerEnqueue(controller, chunk);
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-error
function defaultControllerError(controller: any, error: unknown): void {
    const stream = controller.stream;

    if (stream.state !== READABLE) {
        return;
    }

    resetQueue(controller);
    defaultControllerClearAlgorithms(controller);
    readableStreamError(stream, error);
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-get-desired-size
function defaultControllerGetDesiredSize(controller: any): number | null {
    const state = controller.stream.state;

    if (state === ERRORED) {
        return null;
    }

    if (state === CLOSED) {
        return 0;
    }

    return controller.strategyHWM - controller.queueTotalSize;
}

// https://streams.spec.whatwg.org/#rs-default-controller-has-backpressure
function defaultControllerHasBackpressure(controller: any): boolean {
    return !defaultControllerShouldCallPull(controller);
}

// https://streams.spec.whatwg.org/#readable-stream-default-controller-can-close-or-enqueue
function defaultControllerCanCloseOrEnqueue(controller: any): boolean {
    return !controller.closeRequested && controller.stream.state === READABLE;
}

// https://streams.spec.whatwg.org/#rs-default-controller-private-cancel
function defaultControllerCancelSteps(controller: any, reason: unknown): Promise<undefined> {
    resetQueue(controller);

    const cancelAlgorithm = controller.cancelAlgorithm;
    const result =
        cancelAlgorithm === undefined ? resolvedPromise() : cancelAlgorithm(controller, reason);

    defaultControllerClearAlgorithms(controller);

    return result;
}

// Steps 1-3 of [[PullSteps]] when the queue is not empty.
function defaultControllerTakeChunk(controller: any): unknown {
    const stream = controller.stream;
    const chunk = dequeueValue(controller);

    if (controller.closeRequested && controller.queue.length === 0) {
        defaultControllerClearAlgorithms(controller);
        readableStreamClose(stream);
    } else {
        defaultControllerCallPullIfNeeded(controller);
    }

    return chunk;
}

// https://streams.spec.whatwg.org/#rs-default-controller-private-pull
function defaultControllerPullSteps(controller: any, readRequest: any): void {
    const stream = controller.stream;

    if (controller.queue.length > 0) {
        readRequest.chunkSteps(defaultControllerTakeChunk(controller));
    } else {
        readableStreamAddReadRequest(stream, readRequest);
        defaultControllerCallPullIfNeeded(controller);
    }
}

// https://streams.spec.whatwg.org/#set-up-readable-stream-default-controller
function setUpDefaultController(
    stream: any,
    controller: any,
    startAlgorithm: (controller: any) => unknown,
    highWaterMark: number,
    sizeAlgorithm: Function | undefined,
): void {
    controller.stream = stream;
    resetQueue(controller);
    controller.started = false;
    controller.closeRequested = false;
    controller.pullAgain = false;
    controller.pulling = false;
    controller.strategySizeAlgorithm = sizeAlgorithm;
    controller.strategyHWM = highWaterMark;
    stream.controller = controller;

    const startResult = startAlgorithm(controller);

    uponPromise(
        promiseResolvedWith(startResult),
        () => {
            controller.started = true;
            defaultControllerCallPullIfNeeded(controller);
        },
        (error) => defaultControllerError(controller, error),
    );
}

function userStartAlgorithm(controller: any): unknown {
    const start = controller.startMethod;

    if (start === undefined) {
        return undefined;
    }

    controller.startMethod = undefined;

    return ReflectApply(start, controller.underlying, [controllerObject(controller)]);
}

// https://streams.spec.whatwg.org/#set-up-readable-stream-default-controller-from-underlying-source
function setUpDefaultControllerFromUnderlyingSource(
    stream: any,
    underlyingSource: unknown,
    sourceDict: any,
    highWaterMark: number,
    sizeAlgorithm: Function | undefined,
): void {
    const controller = createDefaultControllerRecord();

    controller.underlying = underlyingSource;
    controller.startMethod = sourceDict.start;

    if (sourceDict.pull !== undefined) {
        controller.pullMethod = sourceDict.pull;
        controller.pullAlgorithm = userPullAlgorithm;
    }

    if (sourceDict.cancel !== undefined) {
        controller.cancelMethod = sourceDict.cancel;
        controller.cancelAlgorithm = userCancelAlgorithm;
    }

    controllerObject(controller);
    setUpDefaultController(stream, controller, userStartAlgorithm, highWaterMark, sizeAlgorithm);
}

// ReadableByteStreamController

function createByteControllerRecord(): any {
    return {
        object: undefined,
        byte: true,
        stream: undefined,
        queue: new Queue(),
        queueTotalSize: 0,
        started: false,
        closeRequested: false,
        pullAgain: false,
        pulling: false,
        autoAllocateChunkSize: undefined,
        byobRequest: null,
        pendingPullIntos: new Queue(),
        strategyHWM: 0,
        pullAlgorithm: undefined,
        cancelAlgorithm: undefined,
        underlying: undefined,
        pullMethod: undefined,
        cancelMethod: undefined,
        startMethod: undefined,
        context: undefined,
        cancelSteps: byteControllerCancelSteps,
        pullSteps: byteControllerPullSteps,
        releaseSteps: byteControllerReleaseSteps,
    };
}

function byteControllerGetBYOBRequest(controller: any): any {
    if (controller.byobRequest === null && controller.pendingPullIntos.length > 0) {
        const firstDescriptor = controller.pendingPullIntos.peek();
        const view = new Uint8Array(
            firstDescriptor.buffer,
            firstDescriptor.byteOffset + firstDescriptor.bytesFilled,
            firstDescriptor.byteLength - firstDescriptor.bytesFilled,
        );
        const request = { object: undefined, controller, view };

        createObject(ReadableStreamBYOBRequest, request);
        controller.byobRequest = request;
    }

    return controller.byobRequest === null ? null : controller.byobRequest.object;
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-get-desired-size
function byteControllerGetDesiredSize(controller: any): number | null {
    const state = controller.stream.state;

    if (state === ERRORED) {
        return null;
    }

    if (state === CLOSED) {
        return 0;
    }

    return controller.strategyHWM - controller.queueTotalSize;
}

function byteControllerClosePublic(controller: any): void {
    if (controller.closeRequested) {
        throw new TypeError('The stream is already closing');
    }

    if (controller.stream.state !== READABLE) {
        throw new TypeError('The stream is not readable');
    }

    byteControllerClose(controller);
}

function byteControllerEnqueuePublic(controller: any, present: number, chunk: unknown): void {
    const context = "Failed to execute 'enqueue' on 'ReadableByteStreamController'";

    requiredArguments(present, 1, context);

    const view = toArrayBufferView(chunk, `${context}: chunk`);
    const info = viewInfo(view);

    if (info.byteLength === 0) {
        throw new TypeError('The chunk must not be empty');
    }

    if (ArrayBufferByteLength(info.buffer) === 0) {
        throw new TypeError("The chunk's buffer must not be empty");
    }

    if (controller.closeRequested) {
        throw new TypeError('The stream is closing');
    }

    if (controller.stream.state !== READABLE) {
        throw new TypeError('The stream is not readable');
    }

    byteControllerEnqueue(controller, view);
}

// https://streams.spec.whatwg.org/#rbs-controller-private-cancel
function byteControllerCancelSteps(controller: any, reason: unknown): Promise<undefined> {
    byteControllerClearPendingPullIntos(controller);
    resetQueue(controller);

    const cancelAlgorithm = controller.cancelAlgorithm;
    const result =
        cancelAlgorithm === undefined ? resolvedPromise() : cancelAlgorithm(controller, reason);

    byteControllerClearAlgorithms(controller);

    return result;
}

// https://streams.spec.whatwg.org/#rbs-controller-private-pull
function byteControllerPullSteps(controller: any, readRequest: any): void {
    const stream = controller.stream;

    if (controller.queueTotalSize > 0) {
        byteControllerFillReadRequestFromQueue(controller, readRequest);

        return;
    }

    const autoAllocateChunkSize = controller.autoAllocateChunkSize;

    if (autoAllocateChunkSize !== undefined) {
        let buffer;

        try {
            buffer = new ArrayBuffer(autoAllocateChunkSize);
        } catch (error) {
            readRequest.errorSteps(error);

            return;
        }

        controller.pendingPullIntos.push({
            buffer,
            bufferByteLength: autoAllocateChunkSize,
            byteOffset: 0,
            byteLength: autoAllocateChunkSize,
            bytesFilled: 0,
            minimumFill: 1,
            elementSize: 1,
            viewConstructor: Uint8Array,
            readerType: READER_DEFAULT,
        });
    }

    readableStreamAddReadRequest(stream, readRequest);
    byteControllerCallPullIfNeeded(controller);
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontroller-releasesteps
function byteControllerReleaseSteps(controller: any): void {
    if (controller.pendingPullIntos.length > 0) {
        const firstPendingPullInto = controller.pendingPullIntos.peek();

        firstPendingPullInto.readerType = READER_NONE;

        const queue = new Queue();

        queue.push(firstPendingPullInto);
        controller.pendingPullIntos = queue;
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-call-pull-if-needed
function byteControllerCallPullIfNeeded(controller: any): void {
    if (!byteControllerShouldCallPull(controller)) {
        return;
    }

    if (controller.pulling) {
        controller.pullAgain = true;

        return;
    }

    controller.pulling = true;

    const pullAlgorithm = controller.pullAlgorithm;
    const pullPromise = pullAlgorithm === undefined ? resolvedPromise() : pullAlgorithm(controller);

    uponPromise(
        pullPromise,
        () => {
            controller.pulling = false;

            if (controller.pullAgain) {
                controller.pullAgain = false;
                byteControllerCallPullIfNeeded(controller);
            }
        },
        (error) => byteControllerError(controller, error),
    );
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-clear-algorithms
function byteControllerClearAlgorithms(controller: any): void {
    controller.pullAlgorithm = undefined;
    controller.cancelAlgorithm = undefined;
    controller.pullMethod = undefined;
    controller.cancelMethod = undefined;
    controller.underlying = undefined;
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-clear-pending-pull-intos
function byteControllerClearPendingPullIntos(controller: any): void {
    byteControllerInvalidateBYOBRequest(controller);
    controller.pendingPullIntos = new Queue();
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-close
function byteControllerClose(controller: any): void {
    const stream = controller.stream;

    if (controller.closeRequested || stream.state !== READABLE) {
        return;
    }

    if (controller.queueTotalSize > 0) {
        controller.closeRequested = true;

        return;
    }

    if (controller.pendingPullIntos.length > 0) {
        const firstPendingPullInto = controller.pendingPullIntos.peek();

        if (firstPendingPullInto.bytesFilled % firstPendingPullInto.elementSize !== 0) {
            const error = new TypeError('Insufficient bytes to fill elements in the given buffer');

            byteControllerError(controller, error);
            throw error;
        }
    }

    byteControllerClearAlgorithms(controller);
    readableStreamClose(stream);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-commit-pull-into-descriptor
function byteControllerCommitPullIntoDescriptor(stream: any, pullIntoDescriptor: any): void {
    let done = false;

    if (stream.state === CLOSED) {
        done = true;
    }

    const filledView = byteControllerConvertPullIntoDescriptor(pullIntoDescriptor);

    if (pullIntoDescriptor.readerType === READER_DEFAULT) {
        readableStreamFulfillReadRequest(stream, filledView, done);
    } else {
        readableStreamFulfillReadIntoRequest(stream, filledView, done);
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-convert-pull-into-descriptor
function byteControllerConvertPullIntoDescriptor(pullIntoDescriptor: any): ArrayBufferView {
    const bytesFilled = pullIntoDescriptor.bytesFilled;
    const elementSize = pullIntoDescriptor.elementSize;
    const buffer = transferArrayBuffer(pullIntoDescriptor.buffer);

    return new pullIntoDescriptor.viewConstructor(
        buffer,
        pullIntoDescriptor.byteOffset,
        bytesFilled / elementSize,
    );
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-enqueue
function byteControllerEnqueue(controller: any, chunk: ArrayBufferView): void {
    const stream = controller.stream;

    if (controller.closeRequested || stream.state !== READABLE) {
        return;
    }

    const { buffer, byteOffset, byteLength } = viewInfo(chunk);

    if (isDetached(buffer)) {
        throw new TypeError("The chunk's buffer is detached");
    }

    const transferredBuffer = transferArrayBuffer(buffer);

    if (controller.pendingPullIntos.length > 0) {
        const firstPendingPullInto = controller.pendingPullIntos.peek();

        if (isDetached(firstPendingPullInto.buffer)) {
            throw new TypeError('The BYOB request buffer is detached');
        }

        byteControllerInvalidateBYOBRequest(controller);
        firstPendingPullInto.buffer = transferArrayBuffer(firstPendingPullInto.buffer);

        if (firstPendingPullInto.readerType === READER_NONE) {
            byteControllerEnqueueDetachedPullIntoToQueue(controller, firstPendingPullInto);
        }
    }

    if (readableStreamHasDefaultReader(stream)) {
        byteControllerProcessReadRequestsUsingQueue(controller);

        if (readableStreamGetNumReadRequests(stream) === 0) {
            byteControllerEnqueueChunkToQueue(
                controller,
                transferredBuffer,
                byteOffset,
                byteLength,
            );
        } else {
            if (controller.pendingPullIntos.length > 0) {
                byteControllerShiftPendingPullInto(controller);
            }

            const transferredView = new Uint8Array(transferredBuffer, byteOffset, byteLength);

            readableStreamFulfillReadRequest(stream, transferredView, false);
        }
    } else if (readableStreamHasBYOBReader(stream)) {
        byteControllerEnqueueChunkToQueue(controller, transferredBuffer, byteOffset, byteLength);

        const filledPullIntos = byteControllerProcessPullIntoDescriptorsUsingQueue(controller);

        for (let index = 0; index < filledPullIntos.length; index++) {
            byteControllerCommitPullIntoDescriptor(stream, filledPullIntos[index]);
        }
    } else {
        byteControllerEnqueueChunkToQueue(controller, transferredBuffer, byteOffset, byteLength);
    }

    byteControllerCallPullIfNeeded(controller);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-enqueue-chunk-to-queue
function byteControllerEnqueueChunkToQueue(
    controller: any,
    buffer: ArrayBuffer,
    byteOffset: number,
    byteLength: number,
): void {
    controller.queue.push({ buffer, byteOffset, byteLength });
    controller.queueTotalSize += byteLength;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontrollerenqueueclonedchunktoqueue
function byteControllerEnqueueClonedChunkToQueue(
    controller: any,
    buffer: ArrayBuffer,
    byteOffset: number,
    byteLength: number,
): void {
    let cloneResult;

    try {
        cloneResult = ArrayBufferPrototypeSlice(buffer, byteOffset, byteOffset + byteLength);
    } catch (error) {
        byteControllerError(controller, error);
        throw error;
    }

    byteControllerEnqueueChunkToQueue(controller, cloneResult, 0, byteLength);
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontrollerenqueuedetachedpullintotoqueue
function byteControllerEnqueueDetachedPullIntoToQueue(
    controller: any,
    pullIntoDescriptor: any,
): void {
    if (pullIntoDescriptor.bytesFilled > 0) {
        byteControllerEnqueueClonedChunkToQueue(
            controller,
            pullIntoDescriptor.buffer,
            pullIntoDescriptor.byteOffset,
            pullIntoDescriptor.bytesFilled,
        );
    }

    byteControllerShiftPendingPullInto(controller);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-error
function byteControllerError(controller: any, error: unknown): void {
    const stream = controller.stream;

    if (stream.state !== READABLE) {
        return;
    }

    byteControllerClearPendingPullIntos(controller);
    resetQueue(controller);
    byteControllerClearAlgorithms(controller);
    readableStreamError(stream, error);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-fill-head-pull-into-descriptor
function byteControllerFillHeadPullIntoDescriptor(
    controller: any,
    size: number,
    pullIntoDescriptor: any,
): void {
    pullIntoDescriptor.bytesFilled += size;
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-fill-pull-into-descriptor-from-queue
function byteControllerFillPullIntoDescriptorFromQueue(
    controller: any,
    pullIntoDescriptor: any,
): boolean {
    const maxBytesToCopy = MathMin(
        controller.queueTotalSize,
        pullIntoDescriptor.byteLength - pullIntoDescriptor.bytesFilled,
    );
    const maxBytesFilled = pullIntoDescriptor.bytesFilled + maxBytesToCopy;
    let totalBytesToCopyRemaining = maxBytesToCopy;
    let ready = false;
    const remainderBytes = maxBytesFilled % pullIntoDescriptor.elementSize;
    const maxAlignedBytes = maxBytesFilled - remainderBytes;

    if (maxAlignedBytes >= pullIntoDescriptor.minimumFill) {
        totalBytesToCopyRemaining = maxAlignedBytes - pullIntoDescriptor.bytesFilled;
        ready = true;
    }

    const queue = controller.queue;

    while (totalBytesToCopyRemaining > 0) {
        const headOfQueue = queue.peek();
        const bytesToCopy = MathMin(totalBytesToCopyRemaining, headOfQueue.byteLength);
        const destStart = pullIntoDescriptor.byteOffset + pullIntoDescriptor.bytesFilled;

        copyDataBlockBytes(
            pullIntoDescriptor.buffer,
            destStart,
            headOfQueue.buffer,
            headOfQueue.byteOffset,
            bytesToCopy,
        );

        if (headOfQueue.byteLength === bytesToCopy) {
            queue.shift();
        } else {
            headOfQueue.byteOffset += bytesToCopy;
            headOfQueue.byteLength -= bytesToCopy;
        }

        controller.queueTotalSize -= bytesToCopy;
        byteControllerFillHeadPullIntoDescriptor(controller, bytesToCopy, pullIntoDescriptor);
        totalBytesToCopyRemaining -= bytesToCopy;
    }

    return ready;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontrollerfillreadrequestfromqueue
function byteControllerFillReadRequestFromQueue(controller: any, readRequest: any): void {
    const entry = controller.queue.shift();

    controller.queueTotalSize -= entry.byteLength;
    byteControllerHandleQueueDrain(controller);

    const view = new Uint8Array(entry.buffer, entry.byteOffset, entry.byteLength);

    readRequest.chunkSteps(view);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-handle-queue-drain
function byteControllerHandleQueueDrain(controller: any): void {
    if (controller.queueTotalSize === 0 && controller.closeRequested) {
        byteControllerClearAlgorithms(controller);
        readableStreamClose(controller.stream);
    } else {
        byteControllerCallPullIfNeeded(controller);
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-invalidate-byob-request
function byteControllerInvalidateBYOBRequest(controller: any): void {
    if (controller.byobRequest === null) {
        return;
    }

    controller.byobRequest.controller = undefined;
    controller.byobRequest.view = null;
    controller.byobRequest = null;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontrollerprocesspullintodescriptorsusingqueue
function byteControllerProcessPullIntoDescriptorsUsingQueue(controller: any): any[] {
    const filledPullIntos: any[] = [];

    while (controller.pendingPullIntos.length > 0) {
        if (controller.queueTotalSize === 0) {
            break;
        }

        const pullIntoDescriptor = controller.pendingPullIntos.peek();

        if (byteControllerFillPullIntoDescriptorFromQueue(controller, pullIntoDescriptor)) {
            byteControllerShiftPendingPullInto(controller);
            filledPullIntos[filledPullIntos.length] = pullIntoDescriptor;
        }
    }

    return filledPullIntos;
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamcontrollerprocessreadrequestsusingqueue
function byteControllerProcessReadRequestsUsingQueue(controller: any): void {
    const reader = controller.stream.reader;

    while (reader.readRequests.length > 0) {
        if (controller.queueTotalSize === 0) {
            return;
        }

        const readRequest = reader.readRequests.shift();

        byteControllerFillReadRequestFromQueue(controller, readRequest);
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-pull-into
function byteControllerPullInto(
    controller: any,
    view: ArrayBufferView,
    min: number,
    readIntoRequest: any,
): void {
    const stream = controller.stream;
    const info = viewInfo(view);
    const elementSize = info.elementSize;
    const ctor = info.constructor;
    const minimumFill = min * elementSize;
    const byteOffset = info.byteOffset;
    const byteLength = info.byteLength;
    let buffer;

    try {
        buffer = transferArrayBuffer(info.buffer);
    } catch (error) {
        readIntoRequest.errorSteps(error);

        return;
    }

    const pullIntoDescriptor = {
        buffer,
        bufferByteLength: ArrayBufferByteLength(buffer),
        byteOffset,
        byteLength,
        bytesFilled: 0,
        minimumFill,
        elementSize,
        viewConstructor: ctor,
        readerType: READER_BYOB,
    };

    if (controller.pendingPullIntos.length > 0) {
        controller.pendingPullIntos.push(pullIntoDescriptor);
        readableStreamAddReadIntoRequest(stream, readIntoRequest);

        return;
    }

    if (stream.state === CLOSED) {
        const emptyView = new ctor(pullIntoDescriptor.buffer, pullIntoDescriptor.byteOffset, 0);

        readIntoRequest.closeSteps(emptyView);

        return;
    }

    if (controller.queueTotalSize > 0) {
        if (byteControllerFillPullIntoDescriptorFromQueue(controller, pullIntoDescriptor)) {
            const filledView = byteControllerConvertPullIntoDescriptor(pullIntoDescriptor);

            byteControllerHandleQueueDrain(controller);
            readIntoRequest.chunkSteps(filledView);

            return;
        }

        if (controller.closeRequested) {
            const error = new TypeError('Insufficient bytes to fill elements in the given buffer');

            byteControllerError(controller, error);
            readIntoRequest.errorSteps(error);

            return;
        }
    }

    controller.pendingPullIntos.push(pullIntoDescriptor);
    readableStreamAddReadIntoRequest(stream, readIntoRequest);
    byteControllerCallPullIfNeeded(controller);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-respond
function byteControllerRespond(controller: any, bytesWritten: number): void {
    const firstDescriptor = controller.pendingPullIntos.peek();
    const state = controller.stream.state;

    if (state === CLOSED) {
        if (bytesWritten !== 0) {
            throw new TypeError('bytesWritten must be 0 when the stream is closed');
        }
    } else {
        if (bytesWritten === 0) {
            throw new TypeError('bytesWritten must be greater than 0 when the stream is readable');
        }

        if (firstDescriptor.bytesFilled + bytesWritten > firstDescriptor.byteLength) {
            throw new RangeError('bytesWritten out of range');
        }
    }

    firstDescriptor.buffer = transferArrayBuffer(firstDescriptor.buffer);
    byteControllerRespondInternal(controller, bytesWritten);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-respond-in-closed-state
function byteControllerRespondInClosedState(controller: any, firstDescriptor: any): void {
    if (firstDescriptor.readerType === READER_NONE) {
        byteControllerShiftPendingPullInto(controller);
    }

    const stream = controller.stream;

    if (readableStreamHasBYOBReader(stream)) {
        const filledPullIntos: any[] = [];

        while (filledPullIntos.length < readableStreamGetNumReadIntoRequests(stream)) {
            filledPullIntos[filledPullIntos.length] =
                byteControllerShiftPendingPullInto(controller);
        }

        for (let index = 0; index < filledPullIntos.length; index++) {
            byteControllerCommitPullIntoDescriptor(stream, filledPullIntos[index]);
        }
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-respond-in-readable-state
function byteControllerRespondInReadableState(
    controller: any,
    bytesWritten: number,
    pullIntoDescriptor: any,
): void {
    byteControllerFillHeadPullIntoDescriptor(controller, bytesWritten, pullIntoDescriptor);

    if (pullIntoDescriptor.readerType === READER_NONE) {
        byteControllerEnqueueDetachedPullIntoToQueue(controller, pullIntoDescriptor);

        const filledPullIntos = byteControllerProcessPullIntoDescriptorsUsingQueue(controller);

        for (let index = 0; index < filledPullIntos.length; index++) {
            byteControllerCommitPullIntoDescriptor(controller.stream, filledPullIntos[index]);
        }

        return;
    }

    if (pullIntoDescriptor.bytesFilled < pullIntoDescriptor.minimumFill) {
        return;
    }

    byteControllerShiftPendingPullInto(controller);

    const remainderSize = pullIntoDescriptor.bytesFilled % pullIntoDescriptor.elementSize;

    if (remainderSize > 0) {
        const end = pullIntoDescriptor.byteOffset + pullIntoDescriptor.bytesFilled;

        byteControllerEnqueueClonedChunkToQueue(
            controller,
            pullIntoDescriptor.buffer,
            end - remainderSize,
            remainderSize,
        );
    }

    pullIntoDescriptor.bytesFilled -= remainderSize;

    const filledPullIntos = byteControllerProcessPullIntoDescriptorsUsingQueue(controller);

    byteControllerCommitPullIntoDescriptor(controller.stream, pullIntoDescriptor);

    for (let index = 0; index < filledPullIntos.length; index++) {
        byteControllerCommitPullIntoDescriptor(controller.stream, filledPullIntos[index]);
    }
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-respond-internal
function byteControllerRespondInternal(controller: any, bytesWritten: number): void {
    const firstDescriptor = controller.pendingPullIntos.peek();

    byteControllerInvalidateBYOBRequest(controller);

    const state = controller.stream.state;

    if (state === CLOSED) {
        byteControllerRespondInClosedState(controller, firstDescriptor);
    } else {
        byteControllerRespondInReadableState(controller, bytesWritten, firstDescriptor);
    }

    byteControllerCallPullIfNeeded(controller);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-respond-with-new-view
function byteControllerRespondWithNewView(controller: any, view: ArrayBufferView): void {
    const firstDescriptor = controller.pendingPullIntos.peek();
    const state = controller.stream.state;
    const info = viewInfo(view);

    if (state === CLOSED) {
        if (info.byteLength !== 0) {
            throw new TypeError("The view's length must be 0 when the stream is closed");
        }
    } else if (info.byteLength === 0) {
        throw new TypeError("The view's length must be greater than 0 when the stream is readable");
    }

    if (firstDescriptor.byteOffset + firstDescriptor.bytesFilled !== info.byteOffset) {
        throw new RangeError('The region specified by view does not match the BYOB request');
    }

    if (firstDescriptor.bufferByteLength !== ArrayBufferByteLength(info.buffer)) {
        throw new RangeError('The buffer of view has a different capacity than the BYOB request');
    }

    if (firstDescriptor.bytesFilled + info.byteLength > firstDescriptor.byteLength) {
        throw new RangeError('The region specified by view is larger than the BYOB request');
    }

    const viewByteLength = info.byteLength;

    firstDescriptor.buffer = transferArrayBuffer(info.buffer);
    byteControllerRespondInternal(controller, viewByteLength);
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-shift-pending-pull-into
function byteControllerShiftPendingPullInto(controller: any): any {
    return controller.pendingPullIntos.shift();
}

// https://streams.spec.whatwg.org/#readable-byte-stream-controller-should-call-pull
function byteControllerShouldCallPull(controller: any): boolean {
    const stream = controller.stream;

    if (stream.state !== READABLE) {
        return false;
    }

    if (controller.closeRequested) {
        return false;
    }

    if (!controller.started) {
        return false;
    }

    if (readableStreamHasDefaultReader(stream) && readableStreamGetNumReadRequests(stream) > 0) {
        return true;
    }

    if (readableStreamHasBYOBReader(stream) && readableStreamGetNumReadIntoRequests(stream) > 0) {
        return true;
    }

    return byteControllerGetDesiredSize(controller) > 0;
}

// https://streams.spec.whatwg.org/#set-up-readable-byte-stream-controller
function setUpByteController(
    stream: any,
    controller: any,
    startAlgorithm: (controller: any) => unknown,
    highWaterMark: number,
    autoAllocateChunkSize: number | undefined,
): void {
    controller.stream = stream;
    controller.pullAgain = false;
    controller.pulling = false;
    controller.byobRequest = null;
    resetQueue(controller);
    controller.closeRequested = false;
    controller.started = false;
    controller.strategyHWM = highWaterMark;
    controller.autoAllocateChunkSize = autoAllocateChunkSize;
    controller.pendingPullIntos = new Queue();
    stream.controller = controller;

    const startResult = startAlgorithm(controller);

    uponPromise(
        promiseResolvedWith(startResult),
        () => {
            controller.started = true;
            byteControllerCallPullIfNeeded(controller);
        },
        (error) => byteControllerError(controller, error),
    );
}

// https://streams.spec.whatwg.org/#set-up-readable-byte-stream-controller-from-underlying-source
function setUpByteControllerFromUnderlyingSource(
    stream: any,
    underlyingSource: unknown,
    sourceDict: any,
    highWaterMark: number,
): void {
    const controller = createByteControllerRecord();

    controller.underlying = underlyingSource;
    controller.startMethod = sourceDict.start;

    if (sourceDict.pull !== undefined) {
        controller.pullMethod = sourceDict.pull;
        controller.pullAlgorithm = userPullAlgorithm;
    }

    if (sourceDict.cancel !== undefined) {
        controller.cancelMethod = sourceDict.cancel;
        controller.cancelAlgorithm = userCancelAlgorithm;
    }

    const autoAllocateChunkSize = sourceDict.autoAllocateChunkSize;

    if (autoAllocateChunkSize === 0) {
        throw new TypeError('autoAllocateChunkSize must be greater than 0');
    }

    controllerObject(controller);
    setUpByteController(
        stream,
        controller,
        userStartAlgorithm,
        highWaterMark,
        autoAllocateChunkSize,
    );
}

// ReadableStreamBYOBRequest

function byobRequestRespondPublic(request: any, present: number, bytesWritten: unknown): void {
    const context = "Failed to execute 'respond' on 'ReadableStreamBYOBRequest'";

    requiredArguments(present, 1, context);

    const written = toUnsignedLongLong(bytesWritten, `${context}: bytesWritten`, ENFORCE_RANGE);

    if (request.controller === undefined) {
        throw new TypeError('The BYOB request has been invalidated');
    }

    if (isDetached(viewBuffer(request.view))) {
        throw new TypeError("The BYOB request's buffer is detached");
    }

    byteControllerRespond(request.controller, written);
}

function byobRequestRespondWithNewViewPublic(request: any, present: number, view: unknown): void {
    const context = "Failed to execute 'respondWithNewView' on 'ReadableStreamBYOBRequest'";

    requiredArguments(present, 1, context);

    const checkedView = toArrayBufferView(view, `${context}: view`);

    if (request.controller === undefined) {
        throw new TypeError('The BYOB request has been invalidated');
    }

    if (isDetached(viewBuffer(checkedView))) {
        throw new TypeError("The view's buffer is detached");
    }

    byteControllerRespondWithNewView(request.controller, checkedView);
}

// Creating streams with internal algorithms

// https://streams.spec.whatwg.org/#create-readable-stream
function createReadableStream(
    startAlgorithm: (controller: any) => unknown,
    pullAlgorithm: ((controller: any) => Promise<any>) | undefined,
    cancelAlgorithm: ((controller: any, reason: unknown) => Promise<any>) | undefined,
    highWaterMark = 1,
    sizeAlgorithm: Function | undefined = undefined,
    context: unknown = undefined,
): any {
    const stream = createStreamRecord();
    const controller = createDefaultControllerRecord();

    controller.pullAlgorithm = pullAlgorithm;
    controller.cancelAlgorithm = cancelAlgorithm;
    controller.context = context;
    createObject(ReadableStream, stream);
    setUpDefaultController(stream, controller, startAlgorithm, highWaterMark, sizeAlgorithm);

    return stream;
}

// https://streams.spec.whatwg.org/#abstract-opdef-createreadablebytestream
function createReadableByteStream(
    startAlgorithm: (controller: any) => unknown,
    pullAlgorithm: ((controller: any) => Promise<any>) | undefined,
    cancelAlgorithm: ((controller: any, reason: unknown) => Promise<any>) | undefined,
    context: unknown = undefined,
): any {
    const stream = createStreamRecord();
    const controller = createByteControllerRecord();

    controller.pullAlgorithm = pullAlgorithm;
    controller.cancelAlgorithm = cancelAlgorithm;
    controller.context = context;
    createObject(ReadableStream, stream);
    setUpByteController(stream, controller, startAlgorithm, 0, undefined);

    return stream;
}

const noStart = (): undefined => undefined;

// Tee

// https://streams.spec.whatwg.org/#readable-stream-tee
function readableStreamTee(stream: any, cloneForBranch2: boolean): any[] {
    if (stream.controller.byte) {
        return readableByteStreamTee(stream);
    }

    return readableStreamDefaultTee(stream, cloneForBranch2);
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablestreamdefaulttee
function readableStreamDefaultTee(stream: any, cloneForBranch2: boolean): any[] {
    const reader = acquireDefaultReader(stream);
    let reading = false;
    let readAgain = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown;
    let reason2: unknown;
    let branch1: any;
    let branch2: any;
    const cancelPromise = newPromise();

    const readRequest = {
        chunkSteps(chunk: unknown) {
            queueMicrotask(() => {
                readAgain = false;

                const chunk1 = chunk;
                let chunk2 = chunk;

                if (!canceled2 && cloneForBranch2) {
                    try {
                        chunk2 = cloneChunk(chunk);
                    } catch (error) {
                        defaultControllerError(branch1.controller, error);
                        defaultControllerError(branch2.controller, error);
                        cancelPromise.resolve(readableStreamCancel(stream, error));

                        return;
                    }
                }

                if (!canceled1) {
                    defaultControllerEnqueue(branch1.controller, chunk1);
                }

                if (!canceled2) {
                    defaultControllerEnqueue(branch2.controller, chunk2);
                }

                reading = false;

                if (readAgain) {
                    pullAlgorithm();
                }
            });
        },
        closeSteps() {
            reading = false;

            if (!canceled1) {
                defaultControllerClose(branch1.controller);
            }

            if (!canceled2) {
                defaultControllerClose(branch2.controller);
            }

            if (!canceled1 || !canceled2) {
                cancelPromise.resolve(undefined);
            }
        },
        errorSteps() {
            reading = false;
        },
    };

    function pullAlgorithm(): Promise<undefined> {
        if (reading) {
            readAgain = true;

            return resolvedPromise();
        }

        reading = true;
        readableStreamDefaultReaderRead(reader, readRequest);

        return resolvedPromise();
    }

    function cancel1Algorithm(controller: any, reason: unknown): Promise<undefined> {
        canceled1 = true;
        reason1 = reason;

        if (canceled2) {
            const compositeReason = [reason1, reason2];

            cancelPromise.resolve(readableStreamCancel(stream, compositeReason));
        }

        return cancelPromise.promise;
    }

    function cancel2Algorithm(controller: any, reason: unknown): Promise<undefined> {
        canceled2 = true;
        reason2 = reason;

        if (canceled1) {
            const compositeReason = [reason1, reason2];

            cancelPromise.resolve(readableStreamCancel(stream, compositeReason));
        }

        return cancelPromise.promise;
    }

    branch1 = createReadableStream(noStart, pullAlgorithm, cancel1Algorithm);
    branch2 = createReadableStream(noStart, pullAlgorithm, cancel2Algorithm);

    uponRejection(reader.closedPromise, (error) => {
        defaultControllerError(branch1.controller, error);
        defaultControllerError(branch2.controller, error);

        if (!canceled1 || !canceled2) {
            cancelPromise.resolve(undefined);
        }
    });

    return [branch1, branch2];
}

// https://streams.spec.whatwg.org/#abstract-opdef-readablebytestreamtee
function readableByteStreamTee(stream: any): any[] {
    let reader = acquireDefaultReader(stream);
    let reading = false;
    let readAgainForBranch1 = false;
    let readAgainForBranch2 = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown;
    let reason2: unknown;
    let branch1: any;
    let branch2: any;
    const cancelPromise = newPromise();

    function forwardReaderError(thisReader: any): void {
        uponRejection(thisReader.closedPromise, (error) => {
            if (thisReader !== reader) {
                return;
            }

            byteControllerError(branch1.controller, error);
            byteControllerError(branch2.controller, error);

            if (!canceled1 || !canceled2) {
                cancelPromise.resolve(undefined);
            }
        });
    }

    function pullWithDefaultReader(): void {
        if (reader.byob) {
            readableStreamBYOBReaderRelease(reader);
            reader = acquireDefaultReader(stream);
            forwardReaderError(reader);
        }

        const readRequest = {
            chunkSteps(chunk: Uint8Array) {
                queueMicrotask(() => {
                    readAgainForBranch1 = false;
                    readAgainForBranch2 = false;

                    const chunk1 = chunk;
                    let chunk2 = chunk;

                    if (!canceled1 && !canceled2) {
                        try {
                            chunk2 = cloneAsUint8Array(chunk);
                        } catch (error) {
                            byteControllerError(branch1.controller, error);
                            byteControllerError(branch2.controller, error);
                            cancelPromise.resolve(readableStreamCancel(stream, error));

                            return;
                        }
                    }

                    if (!canceled1) {
                        byteControllerEnqueue(branch1.controller, chunk1);
                    }

                    if (!canceled2) {
                        byteControllerEnqueue(branch2.controller, chunk2);
                    }

                    reading = false;

                    if (readAgainForBranch1) {
                        pull1Algorithm();
                    } else if (readAgainForBranch2) {
                        pull2Algorithm();
                    }
                });
            },
            closeSteps() {
                reading = false;

                if (!canceled1) {
                    byteControllerClose(branch1.controller);
                }

                if (!canceled2) {
                    byteControllerClose(branch2.controller);
                }

                if (branch1.controller.pendingPullIntos.length > 0) {
                    byteControllerRespond(branch1.controller, 0);
                }

                if (branch2.controller.pendingPullIntos.length > 0) {
                    byteControllerRespond(branch2.controller, 0);
                }

                if (!canceled1 || !canceled2) {
                    cancelPromise.resolve(undefined);
                }
            },
            errorSteps() {
                reading = false;
            },
        };

        readableStreamDefaultReaderRead(reader, readRequest);
    }

    function pullWithBYOBReader(view: ArrayBufferView, forBranch2: boolean): void {
        if (!reader.byob) {
            readableStreamDefaultReaderRelease(reader);
            reader = acquireBYOBReader(stream);
            forwardReaderError(reader);
        }

        const byobBranch = forBranch2 ? branch2 : branch1;
        const otherBranch = forBranch2 ? branch1 : branch2;

        const readIntoRequest = {
            chunkSteps(chunk: ArrayBufferView) {
                queueMicrotask(() => {
                    readAgainForBranch1 = false;
                    readAgainForBranch2 = false;

                    const byobCanceled = forBranch2 ? canceled2 : canceled1;
                    const otherCanceled = forBranch2 ? canceled1 : canceled2;

                    if (!otherCanceled) {
                        let clonedChunk;

                        try {
                            clonedChunk = cloneAsUint8Array(chunk);
                        } catch (error) {
                            byteControllerError(byobBranch.controller, error);
                            byteControllerError(otherBranch.controller, error);
                            cancelPromise.resolve(readableStreamCancel(stream, error));

                            return;
                        }

                        if (!byobCanceled) {
                            byteControllerRespondWithNewView(byobBranch.controller, chunk);
                        }

                        byteControllerEnqueue(otherBranch.controller, clonedChunk);
                    } else if (!byobCanceled) {
                        byteControllerRespondWithNewView(byobBranch.controller, chunk);
                    }

                    reading = false;

                    if (readAgainForBranch1) {
                        pull1Algorithm();
                    } else if (readAgainForBranch2) {
                        pull2Algorithm();
                    }
                });
            },
            closeSteps(chunk: ArrayBufferView | undefined) {
                reading = false;

                const byobCanceled = forBranch2 ? canceled2 : canceled1;
                const otherCanceled = forBranch2 ? canceled1 : canceled2;

                if (!byobCanceled) {
                    byteControllerClose(byobBranch.controller);
                }

                if (!otherCanceled) {
                    byteControllerClose(otherBranch.controller);
                }

                if (chunk !== undefined) {
                    if (!byobCanceled) {
                        byteControllerRespondWithNewView(byobBranch.controller, chunk);
                    }

                    if (!otherCanceled && otherBranch.controller.pendingPullIntos.length > 0) {
                        byteControllerRespond(otherBranch.controller, 0);
                    }
                }

                if (!byobCanceled || !otherCanceled) {
                    cancelPromise.resolve(undefined);
                }
            },
            errorSteps() {
                reading = false;
            },
        };

        readableStreamBYOBReaderRead(reader, view, 1, readIntoRequest);
    }

    function pull1Algorithm(): Promise<undefined> {
        if (reading) {
            readAgainForBranch1 = true;

            return resolvedPromise();
        }

        reading = true;

        const byobRequest = byteControllerGetBYOBRequest(branch1.controller);

        if (byobRequest === null) {
            pullWithDefaultReader();
        } else {
            pullWithBYOBReader(branch1.controller.byobRequest.view, false);
        }

        return resolvedPromise();
    }

    function pull2Algorithm(): Promise<undefined> {
        if (reading) {
            readAgainForBranch2 = true;

            return resolvedPromise();
        }

        reading = true;

        const byobRequest = byteControllerGetBYOBRequest(branch2.controller);

        if (byobRequest === null) {
            pullWithDefaultReader();
        } else {
            pullWithBYOBReader(branch2.controller.byobRequest.view, true);
        }

        return resolvedPromise();
    }

    function cancel1Algorithm(controller: any, reason: unknown): Promise<undefined> {
        canceled1 = true;
        reason1 = reason;

        if (canceled2) {
            cancelPromise.resolve(readableStreamCancel(stream, [reason1, reason2]));
        }

        return cancelPromise.promise;
    }

    function cancel2Algorithm(controller: any, reason: unknown): Promise<undefined> {
        canceled2 = true;
        reason2 = reason;

        if (canceled1) {
            cancelPromise.resolve(readableStreamCancel(stream, [reason1, reason2]));
        }

        return cancelPromise.promise;
    }

    branch1 = createReadableByteStream(noStart, pull1Algorithm, cancel1Algorithm);
    branch2 = createReadableByteStream(noStart, pull2Algorithm, cancel2Algorithm);
    forwardReaderError(reader);

    return [branch1, branch2];
}

function publicTee(stream: any): ReadableStream[] {
    const branches = readableStreamTee(stream, false);

    return [branches[0].object, branches[1].object];
}

// ReadableStream.from

// https://tc39.es/ecma262/#sec-getiterator with kind async. Synchronous iterators are
// wrapped like CreateAsyncFromSyncIterator.
function getAsyncIterator(value: any): any {
    const asyncMethod = value[SymbolAsyncIterator];

    if (asyncMethod !== undefined && asyncMethod !== null) {
        if (typeof asyncMethod !== 'function') {
            throw new TypeError('Symbol.asyncIterator is not a function');
        }

        const iterator = ReflectApply(asyncMethod, value, []);

        if (!isObject(iterator)) {
            throw new TypeError('The async iterator is not an object');
        }

        return { iterator, nextMethod: (iterator as any).next, sync: false };
    }

    const syncMethod = value[SymbolIterator];

    if (syncMethod === undefined || syncMethod === null) {
        throw new TypeError('The value is not async iterable');
    }

    if (typeof syncMethod !== 'function') {
        throw new TypeError('Symbol.iterator is not a function');
    }

    const iterator = ReflectApply(syncMethod, value, []);

    if (!isObject(iterator)) {
        throw new TypeError('The iterator is not an object');
    }

    return { iterator, nextMethod: (iterator as any).next, sync: true };
}

// %AsyncFromSyncIteratorPrototype%.next and .return, including closing the synchronous
// iterator when a value rejects.
function asyncFromSyncContinuation(result: any, record: any, closeOnRejection: boolean) {
    const done = !!result.done;
    let valueWrapper;

    try {
        valueWrapper = promiseResolvedWith(result.value);
    } catch (error) {
        if (!done && closeOnRejection) {
            closeSyncIterator(record);
        }

        return promiseRejectedWith(error);
    }

    return transformPromiseWith(
        valueWrapper,
        (value) => ({ value, done }),
        (error) => {
            if (!done && closeOnRejection) {
                closeSyncIterator(record);
            }

            throw error;
        },
    );
}

function closeSyncIterator(record: any): void {
    try {
        const returnMethod = record.iterator.return;

        if (returnMethod !== undefined && returnMethod !== null) {
            ReflectApply(returnMethod, record.iterator, []);
        }
    } catch {
        // IteratorClose with a throw completion keeps the original error.
    }
}

function iteratorNext(record: any): Promise<any> {
    if (!record.sync) {
        return ReflectApply(record.nextMethod, record.iterator, []);
    }

    let result;

    try {
        result = ReflectApply(record.nextMethod, record.iterator, []);

        if (!isObject(result)) {
            throw new TypeError('The iterator result is not an object');
        }
    } catch (error) {
        return promiseRejectedWith(error);
    }

    return asyncFromSyncContinuation(result, record, true);
}

function iteratorReturn(record: any, reason: unknown): Promise<any> | undefined {
    const iterator = record.iterator;
    const returnMethod = iterator.return;

    if (returnMethod === undefined || returnMethod === null) {
        return undefined;
    }

    if (!record.sync) {
        return ReflectApply(returnMethod, iterator, [reason]);
    }

    let result;

    try {
        result = ReflectApply(returnMethod, iterator, [reason]);

        if (!isObject(result)) {
            throw new TypeError('The iterator result is not an object');
        }
    } catch (error) {
        return promiseRejectedWith(error);
    }

    return asyncFromSyncContinuation(result, record, false);
}

// https://streams.spec.whatwg.org/#readable-stream-from-iterable
function readableStreamFromIterable(asyncIterable: unknown): any {
    let stream: any;
    const iteratorRecord = getAsyncIterator(asyncIterable);

    function pullAlgorithm(): Promise<undefined> {
        let nextResult;

        try {
            nextResult = iteratorNext(iteratorRecord);
        } catch (error) {
            return promiseRejectedWith(error);
        }

        const nextPromise = promiseResolvedWith(nextResult);

        return transformPromiseWith(nextPromise, (iterResult) => {
            if (!isObject(iterResult)) {
                throw new TypeError('The iterator result is not an object');
            }

            if ((iterResult as IteratorResult<unknown>).done) {
                defaultControllerClose(stream.controller);
            } else {
                defaultControllerEnqueue(
                    stream.controller,
                    (iterResult as IteratorResult<unknown>).value,
                );
            }
        });
    }

    function cancelAlgorithm(controller: any, reason: unknown): Promise<undefined> {
        const iterator = iteratorRecord.iterator;
        let returnMethod;

        try {
            returnMethod = iterator.return;
        } catch (error) {
            return promiseRejectedWith(error);
        }

        if (returnMethod === undefined || returnMethod === null) {
            return resolvedPromise();
        }

        let returnResult;

        try {
            returnResult = iteratorReturn(iteratorRecord, reason);
        } catch (error) {
            return promiseRejectedWith(error);
        }

        const returnPromise = promiseResolvedWith(returnResult);

        return transformPromiseWith(returnPromise, (iterResult) => {
            if (!isObject(iterResult)) {
                throw new TypeError('The iterator result is not an object');
            }

            return undefined;
        });
    }

    stream = createReadableStream(noStart, pullAlgorithm, cancelAlgorithm, 0);

    return stream;
}

function readableStreamFrom(present: number, asyncIterable: unknown): ReadableStream {
    requiredArguments(present, 1, "Failed to execute 'from' on 'ReadableStream'");

    // The argument is an IDL async_iterable, which only accepts objects.
    if (!isObject(asyncIterable)) {
        throw new TypeError(
            "Failed to execute 'from' on 'ReadableStream': argument is not an async iterable",
        );
    }

    return readableStreamFromIterable(asyncIterable).object;
}

// Async iteration: https://streams.spec.whatwg.org/#rs-asynciterator

function createAsyncIterator(stream: any, options: unknown): any {
    const { preventCancel } = toIteratorOptions(
        options,
        "Failed to execute 'values' on 'ReadableStream': options",
    );
    const reader = acquireDefaultReader(stream);

    return {
        reader,
        preventCancel,
        ongoingPromise: undefined,
        isFinished: false,
    };
}

const iteratorReadRequest = {
    __proto__: null,
    chunkSteps(this: any, chunk: unknown) {
        this.resolve({ value: chunk, done: false });
    },
    closeSteps(this: any) {
        readableStreamDefaultReaderRelease(this.iterator.reader);
        this.resolve({ value: undefined, done: true });
    },
    errorSteps(this: any, error: unknown) {
        readableStreamDefaultReaderRelease(this.iterator.reader);
        this.reject(error);
    },
};

// https://streams.spec.whatwg.org/#ref-for-dfn-get-the-next-iteration-result
function asyncIteratorGetNext(iterator: any): Promise<any> {
    const reader = iterator.reader;
    const { promise, resolve, reject } = newPromise();

    readableStreamDefaultReaderRead(reader, {
        __proto__: iteratorReadRequest,
        iterator,
        resolve,
        reject,
    });

    return promise;
}

// https://webidl.spec.whatwg.org/#es-asynchronous-iterator-prototype-object
function asyncIteratorNext(iterator: any): Promise<any> {
    const nextSteps = () => {
        if (iterator.isFinished) {
            return promiseResolvedWith({ value: undefined, done: true });
        }

        const nextPromise = asyncIteratorGetNext(iterator);

        return transformPromiseWith(
            nextPromise,
            (result) => {
                iterator.ongoingPromise = undefined;

                if (result.done) {
                    iterator.isFinished = true;
                }

                return result;
            },
            (reason) => {
                iterator.ongoingPromise = undefined;
                iterator.isFinished = true;

                throw reason;
            },
        );
    };

    iterator.ongoingPromise =
        iterator.ongoingPromise === undefined
            ? nextSteps()
            : transformPromiseWith(iterator.ongoingPromise, nextSteps, nextSteps);

    return iterator.ongoingPromise;
}

// https://streams.spec.whatwg.org/#ref-for-asynchronous-iterator-return
function asyncIteratorReturnSteps(iterator: any, value: unknown): Promise<undefined> {
    const reader = iterator.reader;

    if (!iterator.preventCancel) {
        const result = readerGenericCancel(reader, value);

        readableStreamDefaultReaderRelease(reader);

        return result;
    }

    readableStreamDefaultReaderRelease(reader);

    return resolvedPromise();
}

function asyncIteratorReturn(iterator: any, value: unknown): Promise<any> {
    const returnSteps = () => {
        if (iterator.isFinished) {
            return promiseResolvedWith({ value, done: true });
        }

        iterator.isFinished = true;

        return asyncIteratorReturnSteps(iterator, value);
    };

    iterator.ongoingPromise =
        iterator.ongoingPromise === undefined
            ? returnSteps()
            : transformPromiseWith(iterator.ongoingPromise, returnSteps, returnSteps);

    return transformPromiseWith(iterator.ongoingPromise, () => ({ value, done: true }));
}

// Public ReadableStream methods

function publicCancel(stream: any, reason: unknown): Promise<undefined> {
    if (isReadableStreamLocked(stream)) {
        return promiseRejectedWith(new TypeError('Cannot cancel a locked stream'));
    }

    return readableStreamCancel(stream, reason);
}

function publicGetReader(stream: any, options: unknown): any {
    const { mode } = toGetReaderOptions(
        options,
        "Failed to execute 'getReader' on 'ReadableStream': options",
    );

    if (mode === undefined) {
        return readerObject(acquireDefaultReader(stream));
    }

    return readerObject(acquireBYOBReader(stream));
}

function publicPipeThrough(
    stream: any,
    present: number,
    transform: unknown,
    options: unknown,
): ReadableStream {
    const context = "Failed to execute 'pipeThrough' on 'ReadableStream'";

    requiredArguments(present, 1, context);

    const pair = toReadableWritablePair(transform, `${context}: transform`);
    const pipeOptions = toPipeOptions(options, `${context}: options`);
    const readable = readableStreamRecord(pair.readable);
    const writable = writableStreamRecord(pair.writable);

    if (isReadableStreamLocked(stream)) {
        throw new TypeError('Cannot pipe a locked stream');
    }

    if (isWritableStreamLocked(writable)) {
        throw new TypeError('Cannot pipe to a locked stream');
    }

    const promise = readableStreamPipeTo(
        stream,
        writable,
        pipeOptions.preventClose,
        pipeOptions.preventAbort,
        pipeOptions.preventCancel,
        pipeOptions.signal,
    );

    setPromiseIsHandledToTrue(promise);

    return readable.object;
}

function publicPipeTo(
    stream: any,
    present: number,
    destination: unknown,
    options: unknown,
): Promise<undefined> {
    const context = "Failed to execute 'pipeTo' on 'ReadableStream'";

    requiredArguments(present, 1, context);

    const dest = writableStreamRecord(
        toWritableStreamObject(destination, `${context}: destination`),
    );
    const pipeOptions = toPipeOptions(options, `${context}: options`);

    if (isReadableStreamLocked(stream)) {
        return promiseRejectedWith(new TypeError('Cannot pipe a locked stream'));
    }

    if (isWritableStreamLocked(dest)) {
        return promiseRejectedWith(new TypeError('Cannot pipe to a locked stream'));
    }

    return readableStreamPipeTo(
        stream,
        dest,
        pipeOptions.preventClose,
        pipeOptions.preventAbort,
        pipeOptions.preventCancel,
        pipeOptions.signal,
    );
}

// Piping

// Native piping requires both ends to be native, started, idle, and empty, so that moving
// bytes in Rust is indistinguishable from reading and writing each chunk here.
function canPipeNatively(source: any, dest: any): boolean {
    const readController = source.controller;
    const writeController = dest.controller;

    return (
        source.native !== undefined &&
        dest.native !== undefined &&
        source.state === READABLE &&
        readController.started &&
        !readController.pulling &&
        !readController.closeRequested &&
        readController.queueTotalSize === 0 &&
        readController.pendingPullIntos.length === 0 &&
        dest.state === WRITABLE &&
        writeController.started &&
        dest.inFlightWriteRequest === undefined &&
        !writableStreamCloseQueuedOrInFlight(dest) &&
        writeController.queue.length === 0
    );
}

// https://streams.spec.whatwg.org/#readable-stream-pipe-to
function readableStreamPipeTo(
    source: any,
    dest: any,
    preventClose: boolean,
    preventAbort: boolean,
    preventCancel: boolean,
    signal: any,
): Promise<undefined> {
    const reader = acquireDefaultReader(source);
    const writer = acquireWritableStreamDefaultWriter(dest);

    source.disturbed = true;

    let shuttingDown = false;
    let currentWrite = resolvedPromise();
    let nativeControl: unknown = undefined;
    const result = newPromise();
    let abortAlgorithm: (() => void) | undefined;

    if (signal !== undefined) {
        abortAlgorithm = () => {
            const error = abortReason(signal);
            const actions: (() => Promise<undefined>)[] = [];

            if (!preventAbort) {
                actions[actions.length] = () => {
                    if (dest.state === WRITABLE) {
                        return writableStreamAbort(dest, error);
                    }

                    return resolvedPromise();
                };
            }

            if (!preventCancel) {
                actions[actions.length] = () => {
                    if (source.state === READABLE) {
                        return readableStreamCancel(source, error);
                    }

                    return resolvedPromise();
                };
            }

            shutdownWithAnAction(() => waitForAll(actions), true, error);
        };

        if (isAborted(signal)) {
            abortAlgorithm();

            return result.promise;
        }

        addAbortAlgorithm(signal, abortAlgorithm);
    }

    function pipeLoop(): void {
        if (shuttingDown) {
            return;
        }

        uponPromise(
            writer.readyPromise,
            () => {
                if (shuttingDown) {
                    return;
                }

                const desiredSize = writableStreamDefaultWriterGetDesiredSize(writer);

                // Another write may have restored backpressure since the promise resolved.
                if (desiredSize === null) {
                    return;
                }

                if (desiredSize <= 0) {
                    pipeLoop();

                    return;
                }

                readableStreamDefaultReaderRead(reader, pipeReadRequest);
            },
            noop,
        );
    }

    const pipeReadRequest = {
        chunkSteps(chunk: unknown) {
            // Chunk steps can run synchronously inside enqueue(). The write must not, so
            // it waits one microtask. currentWrite covers that gap for shutdown.
            currentWrite = transformPromiseWith(resolvedPromise(), () => {
                // Shutdown without waiting for writes, such as after the destination
                // errored, may already have released the writer.
                if (writer.stream === undefined) {
                    return undefined;
                }

                const write = writableStreamDefaultWriterWrite(writer, chunk);

                pipeLoop();

                return transformPromiseWith(write, undefined, noop);
            });
        },
        closeSteps: noop,
        errorSteps: noop,
    };

    function startNativePipe(): void {
        const control = nativePipeControl();

        nativeControl = control;
        currentWrite = transformPromiseWith(
            nativePipe(source.native, dest.native, control),
            (outcome: [string, string | null]) => {
                nativeControl = undefined;

                const kind = outcome[0];

                if (kind === 'done') {
                    byteControllerClose(source.controller);
                } else if (kind === 'source') {
                    byteControllerError(source.controller, new TypeError(outcome[1]));
                } else if (kind === 'sink') {
                    writableStreamDefaultControllerErrorIfNeeded(
                        dest.controller,
                        new TypeError(outcome[1]),
                    );
                }
            },
            (error) => {
                nativeControl = undefined;
                byteControllerError(source.controller, error);
            },
        );
    }

    function stopNativePipe(): void {
        if (nativeControl !== undefined) {
            nativePipeStop(nativeControl);
        }
    }

    // Errors must be propagated forward.
    isOrBecomesErrored(source, reader.closedPromise, (storedError) => {
        if (!preventAbort) {
            shutdownWithAnAction(() => writableStreamAbort(dest, storedError), true, storedError);
        } else {
            shutdown(true, storedError);
        }
    });

    // Errors must be propagated backward.
    isOrBecomesErrored(dest, writer.closedPromise, (storedError) => {
        if (!preventCancel) {
            shutdownWithAnAction(
                () => readableStreamCancel(source, storedError),
                true,
                storedError,
            );
        } else {
            shutdown(true, storedError);
        }
    });

    // Closing must be propagated forward.
    isOrBecomesClosed(source, reader.closedPromise, () => {
        if (!preventClose) {
            shutdownWithAnAction(() =>
                writableStreamDefaultWriterCloseWithErrorPropagation(writer),
            );
        } else {
            shutdown();
        }
    });

    // Closing must be propagated backward.
    if (writableStreamCloseQueuedOrInFlight(dest) || dest.state === WS_CLOSED) {
        const destClosed = new TypeError(
            'The destination writable stream closed before all data could be piped to it',
        );

        if (!preventCancel) {
            shutdownWithAnAction(() => readableStreamCancel(source, destClosed), true, destClosed);
        } else {
            shutdown(true, destClosed);
        }
    }

    if (source.native !== undefined && dest.native !== undefined) {
        // Both controllers finish starting in reactions queued when the streams were created,
        // so the decision waits for one microtask.
        uponFulfillment(resolvedPromise(), () => {
            if (shuttingDown) {
                return;
            }

            if (canPipeNatively(source, dest)) {
                startNativePipe();
            } else {
                pipeLoop();
            }
        });
    } else {
        pipeLoop();
    }

    function waitForWritesToFinish(): Promise<undefined> {
        const oldCurrentWrite = currentWrite;

        return transformPromiseWith(currentWrite, () =>
            oldCurrentWrite !== currentWrite ? waitForWritesToFinish() : undefined,
        );
    }

    function isOrBecomesErrored(stream: any, promise: Promise<any>, action: (error: any) => void) {
        const errored = stream === source ? stream.state === ERRORED : stream.state === WS_ERRORED;

        if (errored) {
            action(stream.storedError);
        } else {
            uponRejection(promise, action);
        }
    }

    function isOrBecomesClosed(stream: any, promise: Promise<any>, action: () => void) {
        if (stream.state === CLOSED) {
            action();
        } else {
            uponFulfillment(promise, action);
        }
    }

    function shutdownWithAnAction(
        action: () => Promise<any>,
        originalIsError = false,
        originalError: unknown = undefined,
    ): void {
        if (shuttingDown) {
            return;
        }

        shuttingDown = true;
        stopNativePipe();

        if (dest.state === WRITABLE && !writableStreamCloseQueuedOrInFlight(dest)) {
            uponFulfillment(waitForWritesToFinish(), doTheRest);
        } else {
            doTheRest();
        }

        function doTheRest(): void {
            uponPromise(
                action(),
                () => finalize(originalIsError, originalError),
                (newError) => finalize(true, newError),
            );
        }
    }

    function shutdown(isError = false, error: unknown = undefined): void {
        if (shuttingDown) {
            return;
        }

        shuttingDown = true;
        stopNativePipe();

        if (dest.state === WRITABLE && !writableStreamCloseQueuedOrInFlight(dest)) {
            uponFulfillment(waitForWritesToFinish(), () => finalize(isError, error));
        } else {
            finalize(isError, error);
        }
    }

    function finalize(isError: boolean, error: unknown): void {
        writableStreamDefaultWriterRelease(writer);
        readableStreamDefaultReaderRelease(reader);

        if (signal !== undefined) {
            removeAbortAlgorithm(signal, abortAlgorithm);
        }

        if (isError) {
            result.reject(error);
        } else {
            result.resolve(undefined);
        }
    }

    return result.promise;
}

// Waits for every promise, like Promise.all, without user-visible lookups.
function waitForAll(actions: (() => Promise<undefined>)[]): Promise<undefined> {
    const deferred = newPromise();
    let remaining = actions.length;
    let failed = false;

    if (remaining === 0) {
        deferred.resolve(undefined);

        return deferred.promise;
    }

    for (let index = 0; index < actions.length; index++) {
        uponPromise(
            actions[index](),
            () => {
                remaining--;

                if (remaining === 0 && !failed) {
                    deferred.resolve(undefined);
                }
            },
            (error) => {
                if (!failed) {
                    failed = true;
                    deferred.reject(error);
                }
            },
        );
    }

    return deferred.promise;
}

// WritableStream

function createWritableStreamRecord(): any {
    return {
        object: undefined,
        state: WRITABLE,
        storedError: undefined,
        writer: undefined,
        controller: undefined,
        inFlightWriteRequest: undefined,
        closeRequest: undefined,
        inFlightCloseRequest: undefined,
        pendingAbortRequest: undefined,
        writeRequests: new Queue(),
        backpressure: false,
        // The native sink handle of a stream that `createNativeWritableStream()` created.
        native: undefined,
    };
}

// https://streams.spec.whatwg.org/#ws-constructor
function constructWritableStream(
    object: WritableStream,
    present: number,
    underlyingSink: unknown,
    strategy: unknown,
): any {
    const context = "Failed to construct 'WritableStream'";

    if (present > 0 && underlyingSink !== undefined && !isObject(underlyingSink)) {
        throw new TypeError(`${context}: underlyingSink is not an object`);
    }

    const strategyDict = toQueuingStrategy(strategy, `${context}: strategy`);

    if (underlyingSink === undefined) {
        underlyingSink = null;
    }

    const sinkDict = toUnderlyingSink(underlyingSink, `${context}: underlyingSink`);

    if (sinkDict.type !== undefined) {
        throw new RangeError('Invalid type is specified');
    }

    const stream = createWritableStreamRecord();

    stream.object = object;

    const sizeAlgorithm = extractSizeAlgorithm(strategyDict);
    const highWaterMark = extractHighWaterMark(strategyDict, 1);

    setUpWritableControllerFromUnderlyingSink(
        stream,
        underlyingSink,
        sinkDict,
        highWaterMark,
        sizeAlgorithm,
    );

    return stream;
}

// https://streams.spec.whatwg.org/#is-writable-stream-locked
function isWritableStreamLocked(stream: any): boolean {
    return stream.writer !== undefined;
}

function writableStreamAbortPublic(stream: any, reason: unknown): Promise<undefined> {
    if (isWritableStreamLocked(stream)) {
        return promiseRejectedWith(new TypeError('Cannot abort a locked stream'));
    }

    return writableStreamAbort(stream, reason);
}

function writableStreamClosePublic(stream: any): Promise<undefined> {
    if (isWritableStreamLocked(stream)) {
        return promiseRejectedWith(new TypeError('Cannot close a locked stream'));
    }

    if (writableStreamCloseQueuedOrInFlight(stream)) {
        return promiseRejectedWith(new TypeError('The stream is already closing'));
    }

    return writableStreamClose(stream);
}

function acquireWriterObject(stream: any): WritableStreamDefaultWriter {
    const writer = acquireWritableStreamDefaultWriter(stream);

    return writerObject(writer);
}

function writerObject(writer: any): any {
    if (writer.object === undefined) {
        createObject(WritableStreamDefaultWriter, writer);
    }

    return writer.object;
}

// https://streams.spec.whatwg.org/#acquire-writable-stream-default-writer
function acquireWritableStreamDefaultWriter(stream: any): any {
    const writer = createWriterRecord();

    setUpWritableStreamDefaultWriter(writer, stream);

    return writer;
}

// https://streams.spec.whatwg.org/#writable-stream-abort
function writableStreamAbort(stream: any, reason: unknown): Promise<undefined> {
    if (stream.state === WS_CLOSED || stream.state === WS_ERRORED) {
        return resolvedPromise();
    }

    signalAbort(writableControllerSignal(stream.controller), reason);

    const state = stream.state;

    if (state === WS_CLOSED || state === WS_ERRORED) {
        return resolvedPromise();
    }

    if (stream.pendingAbortRequest !== undefined) {
        return stream.pendingAbortRequest.deferred.promise;
    }

    let wasAlreadyErroring = false;

    if (state === ERRORING) {
        wasAlreadyErroring = true;
        reason = undefined;
    }

    const deferred = newPromise();

    stream.pendingAbortRequest = { deferred, reason, wasAlreadyErroring };

    if (!wasAlreadyErroring) {
        writableStreamStartErroring(stream, reason);
    }

    return deferred.promise;
}

// https://streams.spec.whatwg.org/#writable-stream-close
function writableStreamClose(stream: any): Promise<undefined> {
    const state = stream.state;

    if (state === WS_CLOSED || state === WS_ERRORED) {
        return promiseRejectedWith(new TypeError('The stream is closed or errored'));
    }

    const deferred = newPromise();

    stream.closeRequest = deferred;

    const writer = stream.writer;

    if (writer !== undefined && stream.backpressure && state === WRITABLE) {
        resolveWriterReady(writer);
    }

    writableStreamDefaultControllerClose(stream.controller);

    return deferred.promise;
}

// https://streams.spec.whatwg.org/#writable-stream-add-write-request
function writableStreamAddWriteRequest(stream: any): Promise<undefined> {
    const deferred = newPromise();

    stream.writeRequests.push(deferred);

    return deferred.promise;
}

// https://streams.spec.whatwg.org/#writable-stream-deal-with-rejection
function writableStreamDealWithRejection(stream: any, error: unknown): void {
    const state = stream.state;

    if (state === WRITABLE) {
        writableStreamStartErroring(stream, error);

        return;
    }

    writableStreamFinishErroring(stream);
}

// https://streams.spec.whatwg.org/#writable-stream-start-erroring
function writableStreamStartErroring(stream: any, reason: unknown): void {
    const controller = stream.controller;

    stream.state = ERRORING;
    stream.storedError = reason;

    const writer = stream.writer;

    if (writer !== undefined) {
        writableStreamDefaultWriterEnsureReadyPromiseRejected(writer, reason);
    }

    if (!writableStreamHasOperationMarkedInFlight(stream) && controller.started) {
        writableStreamFinishErroring(stream);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-finish-erroring
function writableStreamFinishErroring(stream: any): void {
    stream.state = WS_ERRORED;
    stream.completion?.reject(stream.storedError);
    stream.controller.errorSteps(stream.controller);

    const storedError = stream.storedError;
    const requests = stream.writeRequests;

    stream.writeRequests = new Queue();

    while (requests.length > 0) {
        requests.shift().reject(storedError);
    }

    if (stream.pendingAbortRequest === undefined) {
        writableStreamRejectCloseAndClosedPromiseIfNeeded(stream);

        return;
    }

    const abortRequest = stream.pendingAbortRequest;

    stream.pendingAbortRequest = undefined;

    if (abortRequest.wasAlreadyErroring) {
        abortRequest.deferred.reject(storedError);
        writableStreamRejectCloseAndClosedPromiseIfNeeded(stream);

        return;
    }

    const promise = stream.controller.abortSteps(stream.controller, abortRequest.reason);

    uponPromise(
        promise,
        () => {
            abortRequest.deferred.resolve(undefined);
            writableStreamRejectCloseAndClosedPromiseIfNeeded(stream);
        },
        (reason) => {
            abortRequest.deferred.reject(reason);
            writableStreamRejectCloseAndClosedPromiseIfNeeded(stream);
        },
    );
}

// https://streams.spec.whatwg.org/#writable-stream-finish-in-flight-close
function writableStreamFinishInFlightClose(stream: any): void {
    stream.inFlightCloseRequest.resolve(undefined);
    stream.inFlightCloseRequest = undefined;

    const state = stream.state;

    if (state === ERRORING) {
        stream.storedError = undefined;

        if (stream.pendingAbortRequest !== undefined) {
            stream.pendingAbortRequest.deferred.resolve(undefined);
            stream.pendingAbortRequest = undefined;
        }
    }

    stream.state = WS_CLOSED;
    stream.completion?.resolve(undefined);

    const writer = stream.writer;

    if (writer !== undefined) {
        resolveWriterClosed(writer);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-finish-in-flight-close-with-error
function writableStreamFinishInFlightCloseWithError(stream: any, error: unknown): void {
    stream.inFlightCloseRequest.reject(error);
    stream.inFlightCloseRequest = undefined;

    if (stream.pendingAbortRequest !== undefined) {
        stream.pendingAbortRequest.deferred.reject(error);
        stream.pendingAbortRequest = undefined;
    }

    writableStreamDealWithRejection(stream, error);
}

// https://streams.spec.whatwg.org/#writable-stream-finish-in-flight-write
function writableStreamFinishInFlightWrite(stream: any): void {
    stream.inFlightWriteRequest.resolve(undefined);
    stream.inFlightWriteRequest = undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-finish-in-flight-write-with-error
function writableStreamFinishInFlightWriteWithError(stream: any, error: unknown): void {
    stream.inFlightWriteRequest.reject(error);
    stream.inFlightWriteRequest = undefined;
    writableStreamDealWithRejection(stream, error);
}

// https://streams.spec.whatwg.org/#writable-stream-has-operation-marked-in-flight
function writableStreamHasOperationMarkedInFlight(stream: any): boolean {
    return stream.inFlightWriteRequest !== undefined || stream.inFlightCloseRequest !== undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-mark-close-request-in-flight
function writableStreamMarkCloseRequestInFlight(stream: any): void {
    stream.inFlightCloseRequest = stream.closeRequest;
    stream.closeRequest = undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-mark-first-write-request-in-flight
function writableStreamMarkFirstWriteRequestInFlight(stream: any): void {
    stream.inFlightWriteRequest = stream.writeRequests.shift();
}

// https://streams.spec.whatwg.org/#writable-stream-reject-close-and-closed-promise-if-needed
function writableStreamRejectCloseAndClosedPromiseIfNeeded(stream: any): void {
    if (stream.closeRequest !== undefined) {
        stream.closeRequest.reject(stream.storedError);
        stream.closeRequest = undefined;
    }

    const writer = stream.writer;

    if (writer !== undefined) {
        rejectWriterClosed(writer, stream.storedError);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-close-queued-or-in-flight
function writableStreamCloseQueuedOrInFlight(stream: any): boolean {
    return stream.closeRequest !== undefined || stream.inFlightCloseRequest !== undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-update-backpressure
function writableStreamUpdateBackpressure(stream: any, backpressure: boolean): void {
    const writer = stream.writer;

    if (writer !== undefined && backpressure !== stream.backpressure) {
        if (backpressure) {
            resetWriterReadyPending(writer);
        } else {
            resolveWriterReady(writer);
        }
    }

    stream.backpressure = backpressure;
}

// WritableStreamDefaultWriter

function createWriterRecord(): any {
    return {
        object: undefined,
        stream: undefined,
        closedPromise: undefined,
        closedResolve: undefined,
        closedReject: undefined,
        closedState: PENDING,
        readyPromise: undefined,
        readyResolve: undefined,
        readyReject: undefined,
        readyState: PENDING,
    };
}

function resetWriterReadyPending(writer: any): void {
    const deferred = newPromise();

    writer.readyPromise = deferred.promise;
    writer.readyResolve = deferred.resolve;
    writer.readyReject = deferred.reject;
    writer.readyState = PENDING;
}

function resolveWriterReady(writer: any): void {
    if (writer.readyState !== PENDING) {
        return;
    }

    writer.readyResolve(undefined);
    writer.readyResolve = undefined;
    writer.readyReject = undefined;
    writer.readyState = FULFILLED;
}

function setWriterReadyResolved(writer: any): void {
    writer.readyPromise = resolvedPromise();
    writer.readyResolve = undefined;
    writer.readyReject = undefined;
    writer.readyState = FULFILLED;
}

function setWriterReadyRejected(writer: any, reason: unknown): void {
    writer.readyPromise = promiseRejectedWith(reason);
    setPromiseIsHandledToTrue(writer.readyPromise);
    writer.readyResolve = undefined;
    writer.readyReject = undefined;
    writer.readyState = REJECTED;
}

function resetWriterClosedPending(writer: any): void {
    const deferred = newPromise();

    writer.closedPromise = deferred.promise;
    writer.closedResolve = deferred.resolve;
    writer.closedReject = deferred.reject;
    writer.closedState = PENDING;
}

function resolveWriterClosed(writer: any): void {
    if (writer.closedState !== PENDING) {
        return;
    }

    writer.closedResolve(undefined);
    writer.closedResolve = undefined;
    writer.closedReject = undefined;
    writer.closedState = FULFILLED;
}

function rejectWriterClosed(writer: any, reason: unknown): void {
    if (writer.closedState !== PENDING) {
        return;
    }

    writer.closedReject(reason);
    setPromiseIsHandledToTrue(writer.closedPromise);
    writer.closedResolve = undefined;
    writer.closedReject = undefined;
    writer.closedState = REJECTED;
}

function setWriterClosedRejected(writer: any, reason: unknown): void {
    writer.closedPromise = promiseRejectedWith(reason);
    setPromiseIsHandledToTrue(writer.closedPromise);
    writer.closedResolve = undefined;
    writer.closedReject = undefined;
    writer.closedState = REJECTED;
}

function constructWriter(object: any, present: number, stream: unknown): any {
    requiredArguments(present, 1, "Failed to construct 'WritableStreamDefaultWriter'");

    if (!isWritableStream(stream)) {
        throw new TypeError(
            "Failed to construct 'WritableStreamDefaultWriter': stream is not a WritableStream",
        );
    }

    const writer = createWriterRecord();

    writer.object = object;
    setUpWritableStreamDefaultWriter(writer, writableStreamRecord(stream));

    return writer;
}

// https://streams.spec.whatwg.org/#set-up-writable-stream-default-writer
function setUpWritableStreamDefaultWriter(writer: any, stream: any): void {
    if (isWritableStreamLocked(stream)) {
        throw new TypeError('The stream is locked to a writer');
    }

    writer.stream = stream;
    stream.writer = writer;

    const state = stream.state;

    if (state === WRITABLE) {
        if (!writableStreamCloseQueuedOrInFlight(stream) && stream.backpressure) {
            resetWriterReadyPending(writer);
        } else {
            setWriterReadyResolved(writer);
        }

        resetWriterClosedPending(writer);
    } else if (state === ERRORING) {
        setWriterReadyRejected(writer, stream.storedError);
        resetWriterClosedPending(writer);
    } else if (state === WS_CLOSED) {
        setWriterReadyResolved(writer);
        writer.closedPromise = resolvedPromise();
        writer.closedState = FULFILLED;
    } else {
        const storedError = stream.storedError;

        setWriterReadyRejected(writer, storedError);
        setWriterClosedRejected(writer, storedError);
    }
}

function writerGetDesiredSizePublic(writer: any): number | null {
    if (writer.stream === undefined) {
        throw new TypeError('The writer has been released');
    }

    return writableStreamDefaultWriterGetDesiredSize(writer);
}

function writerAbortPublic(writer: any, reason: unknown): Promise<undefined> {
    if (writer.stream === undefined) {
        return promiseRejectedWith(new TypeError('The writer has been released'));
    }

    return writableStreamAbort(writer.stream, reason);
}

function writerClosePublic(writer: any): Promise<undefined> {
    const stream = writer.stream;

    if (stream === undefined) {
        return promiseRejectedWith(new TypeError('The writer has been released'));
    }

    if (writableStreamCloseQueuedOrInFlight(stream)) {
        return promiseRejectedWith(new TypeError('The stream is already closing'));
    }

    return writableStreamClose(stream);
}

function writerReleaseLockPublic(writer: any): void {
    if (writer.stream === undefined) {
        return;
    }

    writableStreamDefaultWriterRelease(writer);
}

function writerWritePublic(writer: any, chunk: unknown): Promise<undefined> {
    if (writer.stream === undefined) {
        return promiseRejectedWith(new TypeError('The writer has been released'));
    }

    return writableStreamDefaultWriterWrite(writer, chunk);
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-close-with-error-propagation
function writableStreamDefaultWriterCloseWithErrorPropagation(writer: any): Promise<undefined> {
    const stream = writer.stream;
    const state = stream.state;

    if (writableStreamCloseQueuedOrInFlight(stream) || state === WS_CLOSED) {
        return resolvedPromise();
    }

    if (state === WS_ERRORED) {
        return promiseRejectedWith(stream.storedError);
    }

    return writableStreamClose(stream);
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-ensure-closed-promise-rejected
function writableStreamDefaultWriterEnsureClosedPromiseRejected(writer: any, error: unknown) {
    if (writer.closedState === PENDING) {
        rejectWriterClosed(writer, error);
    } else {
        setWriterClosedRejected(writer, error);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-ensure-ready-promise-rejected
function writableStreamDefaultWriterEnsureReadyPromiseRejected(writer: any, error: unknown) {
    if (writer.readyState === PENDING) {
        writer.readyReject(error);
        setPromiseIsHandledToTrue(writer.readyPromise);
        writer.readyResolve = undefined;
        writer.readyReject = undefined;
        writer.readyState = REJECTED;
    } else {
        setWriterReadyRejected(writer, error);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-get-desired-size
function writableStreamDefaultWriterGetDesiredSize(writer: any): number | null {
    const stream = writer.stream;
    const state = stream.state;

    if (state === WS_ERRORED || state === ERRORING) {
        return null;
    }

    if (state === WS_CLOSED) {
        return 0;
    }

    return writableControllerGetDesiredSize(stream.controller);
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-release
function writableStreamDefaultWriterRelease(writer: any): void {
    const stream = writer.stream;
    const releasedError = new TypeError('The writer was released');

    writableStreamDefaultWriterEnsureReadyPromiseRejected(writer, releasedError);
    writableStreamDefaultWriterEnsureClosedPromiseRejected(writer, releasedError);
    stream.writer = undefined;
    writer.stream = undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-default-writer-write
function writableStreamDefaultWriterWrite(writer: any, chunk: unknown): Promise<undefined> {
    const stream = writer.stream;
    const controller = stream.controller;
    const chunkSize = writableControllerGetChunkSize(controller, chunk);

    if (stream !== writer.stream) {
        return promiseRejectedWith(new TypeError('The writer was released'));
    }

    const state = stream.state;

    if (state === WS_ERRORED) {
        return promiseRejectedWith(stream.storedError);
    }

    if (writableStreamCloseQueuedOrInFlight(stream) || state === WS_CLOSED) {
        return promiseRejectedWith(new TypeError('The stream is closing or closed'));
    }

    if (state === ERRORING) {
        return promiseRejectedWith(stream.storedError);
    }

    const promise = writableStreamAddWriteRequest(stream);

    writableControllerWrite(controller, chunk, chunkSize);

    return promise;
}

// WritableStreamDefaultController

function createWritableControllerRecord(): any {
    return {
        object: undefined,
        stream: undefined,
        queue: new Queue(),
        queueTotalSize: 0,
        started: false,
        strategyHWM: 0,
        strategySizeAlgorithm: undefined,
        // Created on first access unless the stream is aborted earlier.
        signal: undefined,
        writeAlgorithm: undefined,
        closeAlgorithm: undefined,
        abortAlgorithm: undefined,
        underlying: undefined,
        startMethod: undefined,
        writeMethod: undefined,
        closeMethod: undefined,
        abortMethod: undefined,
        context: undefined,
        abortSteps: writableControllerAbortSteps,
        errorSteps: writableControllerErrorSteps,
    };
}

function writableControllerObject(controller: any): any {
    if (controller.object === undefined) {
        createObject(WritableStreamDefaultController, controller);
    }

    return controller.object;
}

function writableControllerSignal(controller: any): any {
    controller.signal ??= createAbortSignal();

    return controller.signal;
}

function writableControllerErrorPublic(controller: any, error: unknown): void {
    if (controller.stream.state !== WRITABLE) {
        return;
    }

    writableControllerError(controller, error);
}

// https://streams.spec.whatwg.org/#ws-default-controller-private-abort
function writableControllerAbortSteps(controller: any, reason: unknown): Promise<undefined> {
    const abortAlgorithm = controller.abortAlgorithm;
    const result =
        abortAlgorithm === undefined ? resolvedPromise() : abortAlgorithm(controller, reason);

    writableControllerClearAlgorithms(controller);

    return result;
}

// https://streams.spec.whatwg.org/#ws-default-controller-private-error
function writableControllerErrorSteps(controller: any): void {
    resetQueue(controller);
}

function userWriteAlgorithm(controller: any, chunk: unknown): Promise<undefined> {
    return invokePromiseCallback2(
        controller.writeMethod,
        controller.underlying,
        chunk,
        controller.object,
    );
}

function userCloseAlgorithm(controller: any): Promise<undefined> {
    try {
        return promiseResolvedWith(ReflectApply(controller.closeMethod, controller.underlying, []));
    } catch (error) {
        return promiseRejectedWith(error);
    }
}

function userAbortAlgorithm(controller: any, reason: unknown): Promise<undefined> {
    return invokePromiseCallback(controller.abortMethod, controller.underlying, reason);
}

function userWritableStartAlgorithm(controller: any): unknown {
    const start = controller.startMethod;

    if (start === undefined) {
        return undefined;
    }

    controller.startMethod = undefined;

    return ReflectApply(start, controller.underlying, [writableControllerObject(controller)]);
}

// https://streams.spec.whatwg.org/#set-up-writable-stream-default-controller
function setUpWritableController(
    stream: any,
    controller: any,
    startAlgorithm: (controller: any) => unknown,
    highWaterMark: number,
    sizeAlgorithm: Function | undefined,
): void {
    controller.stream = stream;
    stream.controller = controller;
    resetQueue(controller);
    controller.started = false;
    controller.strategySizeAlgorithm = sizeAlgorithm;
    controller.strategyHWM = highWaterMark;

    const backpressure = writableControllerGetBackpressure(controller);

    writableStreamUpdateBackpressure(stream, backpressure);

    const startResult = startAlgorithm(controller);
    const startPromise = promiseResolvedWith(startResult);

    uponPromise(
        startPromise,
        () => {
            controller.started = true;
            writableControllerAdvanceQueueIfNeeded(controller);
        },
        (error) => {
            controller.started = true;
            writableStreamDealWithRejection(stream, error);
        },
    );
}

// https://streams.spec.whatwg.org/#set-up-writable-stream-default-controller-from-underlying-sink
function setUpWritableControllerFromUnderlyingSink(
    stream: any,
    underlyingSink: unknown,
    sinkDict: any,
    highWaterMark: number,
    sizeAlgorithm: Function | undefined,
): void {
    const controller = createWritableControllerRecord();

    controller.underlying = underlyingSink;
    controller.startMethod = sinkDict.start;

    if (sinkDict.write !== undefined) {
        controller.writeMethod = sinkDict.write;
        controller.writeAlgorithm = userWriteAlgorithm;
    }

    if (sinkDict.close !== undefined) {
        controller.closeMethod = sinkDict.close;
        controller.closeAlgorithm = userCloseAlgorithm;
    }

    if (sinkDict.abort !== undefined) {
        controller.abortMethod = sinkDict.abort;
        controller.abortAlgorithm = userAbortAlgorithm;
    }

    writableControllerObject(controller);
    setUpWritableController(
        stream,
        controller,
        userWritableStartAlgorithm,
        highWaterMark,
        sizeAlgorithm,
    );
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-advance-queue-if-needed
function writableControllerAdvanceQueueIfNeeded(controller: any): void {
    const stream = controller.stream;

    if (!controller.started) {
        return;
    }

    if (stream.inFlightWriteRequest !== undefined) {
        return;
    }

    const state = stream.state;

    if (state === ERRORING) {
        writableStreamFinishErroring(stream);

        return;
    }

    if (controller.queue.length === 0) {
        return;
    }

    const value = controller.queue.peek();

    if (value === CLOSE_SENTINEL) {
        writableControllerProcessClose(controller);
    } else {
        writableControllerProcessWrite(controller, value);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-clear-algorithms
function writableControllerClearAlgorithms(controller: any): void {
    controller.writeAlgorithm = undefined;
    controller.closeAlgorithm = undefined;
    controller.abortAlgorithm = undefined;
    controller.writeMethod = undefined;
    controller.closeMethod = undefined;
    controller.abortMethod = undefined;
    controller.strategySizeAlgorithm = undefined;
    controller.underlying = undefined;
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-close
function writableStreamDefaultControllerClose(controller: any): void {
    enqueueValueWithSize(controller, CLOSE_SENTINEL, 0);
    writableControllerAdvanceQueueIfNeeded(controller);
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-error
function writableControllerError(controller: any, error: unknown): void {
    const stream = controller.stream;

    writableControllerClearAlgorithms(controller);
    writableStreamStartErroring(stream, error);
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-error-if-needed
function writableStreamDefaultControllerErrorIfNeeded(controller: any, error: unknown): void {
    if (controller.stream.state === WRITABLE) {
        writableControllerError(controller, error);
    }
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-get-backpressure
function writableControllerGetBackpressure(controller: any): boolean {
    return writableControllerGetDesiredSize(controller) <= 0;
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-get-chunk-size
function writableControllerGetChunkSize(controller: any, chunk: unknown): number {
    const sizeAlgorithm = controller.strategySizeAlgorithm;

    if (sizeAlgorithm === undefined) {
        // Cleared algorithms report a size of one, as the default strategy does.
        return 1;
    }

    try {
        return callSizeAlgorithm(sizeAlgorithm, chunk);
    } catch (error) {
        writableStreamDefaultControllerErrorIfNeeded(controller, error);

        return 1;
    }
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-get-desired-size
function writableControllerGetDesiredSize(controller: any): number {
    return controller.strategyHWM - controller.queueTotalSize;
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-process-close
function writableControllerProcessClose(controller: any): void {
    const stream = controller.stream;

    writableStreamMarkCloseRequestInFlight(stream);
    dequeueValue(controller);

    const closeAlgorithm = controller.closeAlgorithm;
    const sinkClosePromise =
        closeAlgorithm === undefined ? resolvedPromise() : closeAlgorithm(controller);

    writableControllerClearAlgorithms(controller);
    uponPromise(
        sinkClosePromise,
        () => writableStreamFinishInFlightClose(stream),
        (reason) => writableStreamFinishInFlightCloseWithError(stream, reason),
    );
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-process-write
function writableControllerProcessWrite(controller: any, chunk: unknown): void {
    const stream = controller.stream;

    writableStreamMarkFirstWriteRequestInFlight(stream);

    const writeAlgorithm = controller.writeAlgorithm;
    const sinkWritePromise =
        writeAlgorithm === undefined ? resolvedPromise() : writeAlgorithm(controller, chunk);

    uponPromise(
        sinkWritePromise,
        () => {
            writableStreamFinishInFlightWrite(stream);

            const state = stream.state;

            dequeueValue(controller);

            if (!writableStreamCloseQueuedOrInFlight(stream) && state === WRITABLE) {
                const backpressure = writableControllerGetBackpressure(controller);

                writableStreamUpdateBackpressure(stream, backpressure);
            }

            writableControllerAdvanceQueueIfNeeded(controller);
        },
        (reason) => {
            if (stream.state === WRITABLE) {
                writableControllerClearAlgorithms(controller);
            }

            writableStreamFinishInFlightWriteWithError(stream, reason);
        },
    );
}

// https://streams.spec.whatwg.org/#writable-stream-default-controller-write
function writableControllerWrite(controller: any, chunk: unknown, chunkSize: number): void {
    try {
        enqueueValueWithSize(controller, chunk, chunkSize);
    } catch (error) {
        writableStreamDefaultControllerErrorIfNeeded(controller, error);

        return;
    }

    const stream = controller.stream;

    if (!writableStreamCloseQueuedOrInFlight(stream) && stream.state === WRITABLE) {
        const backpressure = writableControllerGetBackpressure(controller);

        writableStreamUpdateBackpressure(stream, backpressure);
    }

    writableControllerAdvanceQueueIfNeeded(controller);
}

// TransformStream

// https://streams.spec.whatwg.org/#ts-constructor
function constructTransformStream(
    object: TransformStream,
    present: number,
    transformer: unknown,
    writableStrategy: unknown,
    readableStrategy: unknown,
): any {
    const context = "Failed to construct 'TransformStream'";

    if (present > 0 && transformer !== undefined && !isObject(transformer)) {
        throw new TypeError(`${context}: transformer is not an object`);
    }

    const writableStrategyDict = toQueuingStrategy(
        writableStrategy,
        `${context}: writableStrategy`,
    );
    const readableStrategyDict = toQueuingStrategy(
        readableStrategy,
        `${context}: readableStrategy`,
    );

    if (transformer === undefined) {
        transformer = null;
    }

    const transformerDict = toTransformer(transformer, `${context}: transformer`);

    if (transformerDict.readableType !== undefined) {
        throw new RangeError('Invalid readableType specified');
    }

    if (transformerDict.writableType !== undefined) {
        throw new RangeError('Invalid writableType specified');
    }

    const readableHighWaterMark = extractHighWaterMark(readableStrategyDict, 0);
    const readableSizeAlgorithm = extractSizeAlgorithm(readableStrategyDict);
    const writableHighWaterMark = extractHighWaterMark(writableStrategyDict, 1);
    const writableSizeAlgorithm = extractSizeAlgorithm(writableStrategyDict);
    const startPromise = newPromise();
    const stream = createTransformStreamRecord();

    stream.object = object;
    initializeTransformStream(
        stream,
        startPromise.promise,
        writableHighWaterMark,
        writableSizeAlgorithm,
        readableHighWaterMark,
        readableSizeAlgorithm,
    );

    const controller = setUpTransformControllerFromTransformer(
        stream,
        transformer,
        transformerDict,
    );

    if (transformerDict.start !== undefined) {
        startPromise.resolve(ReflectApply(transformerDict.start, transformer, [controller.object]));
    } else {
        startPromise.resolve(undefined);
    }

    return stream;
}

function createTransformStreamRecord(): any {
    return {
        object: undefined,
        readable: undefined,
        writable: undefined,
        backpressure: undefined,
        backpressureChangePromise: undefined,
        controller: undefined,
    };
}

function transformWritableWrite(controller: any, chunk: unknown): Promise<undefined> {
    return transformStreamDefaultSinkWriteAlgorithm(controller.context, chunk);
}

function transformWritableAbort(controller: any, reason: unknown): Promise<undefined> {
    return transformStreamDefaultSinkAbortAlgorithm(controller.context, reason);
}

function transformWritableClose(controller: any): Promise<undefined> {
    return transformStreamDefaultSinkCloseAlgorithm(controller.context);
}

function transformReadablePull(controller: any): Promise<undefined> {
    return transformStreamDefaultSourcePullAlgorithm(controller.context);
}

function transformReadableCancel(controller: any, reason: unknown): Promise<undefined> {
    return transformStreamDefaultSourceCancelAlgorithm(controller.context, reason);
}

// https://streams.spec.whatwg.org/#initialize-transform-stream
function initializeTransformStream(
    stream: any,
    startPromise: Promise<unknown>,
    writableHighWaterMark: number,
    writableSizeAlgorithm: Function | undefined,
    readableHighWaterMark: number,
    readableSizeAlgorithm: Function | undefined,
): void {
    const startAlgorithm = () => startPromise;
    const writable = createWritableStreamRecord();
    const writableController = createWritableControllerRecord();

    writableController.writeAlgorithm = transformWritableWrite;
    writableController.closeAlgorithm = transformWritableClose;
    writableController.abortAlgorithm = transformWritableAbort;
    writableController.context = stream;
    createObject(WritableStream, writable);
    setUpWritableController(
        writable,
        writableController,
        startAlgorithm,
        writableHighWaterMark,
        writableSizeAlgorithm,
    );
    stream.writable = writable;

    const readable = createStreamRecord();
    const readableController = createDefaultControllerRecord();

    readableController.pullAlgorithm = transformReadablePull;
    readableController.cancelAlgorithm = transformReadableCancel;
    readableController.context = stream;
    createObject(ReadableStream, readable);
    setUpDefaultController(
        readable,
        readableController,
        startAlgorithm,
        readableHighWaterMark,
        readableSizeAlgorithm,
    );
    stream.readable = readable;
    stream.backpressure = undefined;
    stream.backpressureChangePromise = undefined;
    transformStreamSetBackpressure(stream, true);
    stream.controller = undefined;
}

// https://streams.spec.whatwg.org/#transform-stream-error
function transformStreamError(stream: any, error: unknown): void {
    defaultControllerError(stream.readable.controller, error);
    transformStreamErrorWritableAndUnblockWrite(stream, error);
}

// https://streams.spec.whatwg.org/#transform-stream-error-writable-and-unblock-write
function transformStreamErrorWritableAndUnblockWrite(stream: any, error: unknown): void {
    transformControllerClearAlgorithms(stream.controller);
    writableStreamDefaultControllerErrorIfNeeded(stream.writable.controller, error);
    transformStreamUnblockWrite(stream);
}

// https://streams.spec.whatwg.org/#transform-stream-set-backpressure
function transformStreamSetBackpressure(stream: any, backpressure: boolean): void {
    if (stream.backpressureChangePromise !== undefined) {
        stream.backpressureChangePromise.resolve(undefined);
    }

    stream.backpressureChangePromise = newPromise();
    stream.backpressure = backpressure;
}

// https://streams.spec.whatwg.org/#transform-stream-unblock-write
function transformStreamUnblockWrite(stream: any): void {
    if (stream.backpressure) {
        transformStreamSetBackpressure(stream, false);
    }
}

function createTransformControllerRecord(): any {
    return {
        object: undefined,
        stream: undefined,
        transformAlgorithm: undefined,
        flushAlgorithm: undefined,
        cancelAlgorithm: undefined,
        finishPromise: undefined,
        underlying: undefined,
        transformMethod: undefined,
        flushMethod: undefined,
        cancelMethod: undefined,
        context: undefined,
        cleared: false,
    };
}

// https://streams.spec.whatwg.org/#set-up-transform-stream-default-controller
function setUpTransformController(stream: any, controller: any): void {
    controller.stream = stream;
    stream.controller = controller;
    controller.finishPromise = undefined;
}

function userTransformAlgorithm(controller: any, chunk: unknown): Promise<undefined> {
    return invokePromiseCallback2(
        controller.transformMethod,
        controller.underlying,
        chunk,
        controller.object,
    );
}

function userFlushAlgorithm(controller: any): Promise<undefined> {
    return invokePromiseCallback(controller.flushMethod, controller.underlying, controller.object);
}

function userTransformCancelAlgorithm(controller: any, reason: unknown): Promise<undefined> {
    return invokePromiseCallback(controller.cancelMethod, controller.underlying, reason);
}

// https://streams.spec.whatwg.org/#set-up-transform-stream-default-controller-from-transformer
function setUpTransformControllerFromTransformer(
    stream: any,
    transformer: unknown,
    transformerDict: any,
): any {
    const controller = createTransformControllerRecord();

    controller.underlying = transformer;

    if (transformerDict.transform !== undefined) {
        controller.transformMethod = transformerDict.transform;
        controller.transformAlgorithm = userTransformAlgorithm;
    }

    if (transformerDict.flush !== undefined) {
        controller.flushMethod = transformerDict.flush;
        controller.flushAlgorithm = userFlushAlgorithm;
    }

    if (transformerDict.cancel !== undefined) {
        controller.cancelMethod = transformerDict.cancel;
        controller.cancelAlgorithm = userTransformCancelAlgorithm;
    }

    createObject(TransformStreamDefaultController, controller);
    setUpTransformController(stream, controller);

    return controller;
}

// https://streams.spec.whatwg.org/#transform-stream-default-controller-clear-algorithms
function transformControllerClearAlgorithms(controller: any): void {
    controller.transformAlgorithm = undefined;
    controller.flushAlgorithm = undefined;
    controller.cancelAlgorithm = undefined;
    controller.transformMethod = undefined;
    controller.flushMethod = undefined;
    controller.cancelMethod = undefined;
    controller.underlying = undefined;
    // Marks the algorithms as cleared, so later transforms do not pass chunks through.
    controller.cleared = true;
}

function transformControllerDesiredSize(controller: any): number | null {
    const readableController = controller.stream.readable.controller;

    return defaultControllerGetDesiredSize(readableController);
}

// https://streams.spec.whatwg.org/#transform-stream-default-controller-enqueue
function transformControllerEnqueue(controller: any, chunk: unknown): void {
    const stream = controller.stream;
    const readableController = stream.readable.controller;

    if (!defaultControllerCanCloseOrEnqueue(readableController)) {
        throw new TypeError('The readable side is not in a state that permits enqueue');
    }

    try {
        defaultControllerEnqueue(readableController, chunk);
    } catch (error) {
        transformStreamErrorWritableAndUnblockWrite(stream, error);

        throw stream.readable.storedError;
    }

    const backpressure = defaultControllerHasBackpressure(readableController);

    if (backpressure !== stream.backpressure) {
        transformStreamSetBackpressure(stream, true);
    }
}

function transformControllerEnqueuePublic(controller: any, chunk: unknown): void {
    transformControllerEnqueue(controller, chunk);
}

function transformControllerErrorPublic(controller: any, reason: unknown): void {
    transformStreamError(controller.stream, reason);
}

// https://streams.spec.whatwg.org/#transform-stream-default-controller-perform-transform
function transformControllerPerformTransform(controller: any, chunk: unknown): Promise<undefined> {
    let transformPromise;

    if (controller.transformAlgorithm !== undefined) {
        transformPromise = controller.transformAlgorithm(controller, chunk);
    } else if (controller.cleared) {
        transformPromise = resolvedPromise();
    } else {
        // The default transform algorithm enqueues the chunk unchanged.
        try {
            transformControllerEnqueue(controller, chunk);
            transformPromise = resolvedPromise();
        } catch (error) {
            transformPromise = promiseRejectedWith(error);
        }
    }

    return transformPromiseWith(transformPromise, undefined, (error) => {
        transformStreamError(controller.stream, error);

        throw error;
    });
}

// https://streams.spec.whatwg.org/#transform-stream-default-controller-terminate
function transformControllerTerminate(controller: any): void {
    const stream = controller.stream;

    defaultControllerClose(stream.readable.controller);

    const error = new TypeError('The transform stream has been terminated');

    transformStreamErrorWritableAndUnblockWrite(stream, error);
}

function transformControllerTerminatePublic(controller: any): void {
    transformControllerTerminate(controller);
}

// https://streams.spec.whatwg.org/#transform-stream-default-sink-write-algorithm
function transformStreamDefaultSinkWriteAlgorithm(stream: any, chunk: unknown): Promise<undefined> {
    const controller = stream.controller;

    if (stream.backpressure) {
        const backpressureChangePromise = stream.backpressureChangePromise.promise;

        return transformPromiseWith(backpressureChangePromise, () => {
            const writable = stream.writable;
            const state = writable.state;

            if (state === ERRORING) {
                throw writable.storedError;
            }

            return transformControllerPerformTransform(controller, chunk);
        });
    }

    return transformControllerPerformTransform(controller, chunk);
}

// https://streams.spec.whatwg.org/#transform-stream-default-sink-abort-algorithm
function transformStreamDefaultSinkAbortAlgorithm(
    stream: any,
    reason: unknown,
): Promise<undefined> {
    const controller = stream.controller;

    if (controller.finishPromise !== undefined) {
        return controller.finishPromise.promise;
    }

    const readable = stream.readable;

    controller.finishPromise = newPromise();

    const cancelPromise =
        controller.cancelAlgorithm === undefined
            ? resolvedPromise()
            : controller.cancelAlgorithm(controller, reason);

    transformControllerClearAlgorithms(controller);
    uponPromise(
        cancelPromise,
        () => {
            if (readable.state === ERRORED) {
                controller.finishPromise.reject(readable.storedError);
            } else {
                defaultControllerError(readable.controller, reason);
                controller.finishPromise.resolve(undefined);
            }
        },
        (error) => {
            defaultControllerError(readable.controller, error);
            controller.finishPromise.reject(error);
        },
    );

    return controller.finishPromise.promise;
}

// https://streams.spec.whatwg.org/#transform-stream-default-sink-close-algorithm
function transformStreamDefaultSinkCloseAlgorithm(stream: any): Promise<undefined> {
    const controller = stream.controller;

    if (controller.finishPromise !== undefined) {
        return controller.finishPromise.promise;
    }

    const readable = stream.readable;

    controller.finishPromise = newPromise();

    const flushPromise =
        controller.flushAlgorithm === undefined
            ? resolvedPromise()
            : controller.flushAlgorithm(controller);

    transformControllerClearAlgorithms(controller);
    uponPromise(
        flushPromise,
        () => {
            if (readable.state === ERRORED) {
                controller.finishPromise.reject(readable.storedError);
            } else {
                defaultControllerClose(readable.controller);
                controller.finishPromise.resolve(undefined);
            }
        },
        (error) => {
            defaultControllerError(readable.controller, error);
            controller.finishPromise.reject(error);
        },
    );

    return controller.finishPromise.promise;
}

// https://streams.spec.whatwg.org/#transform-stream-default-source-pull
function transformStreamDefaultSourcePullAlgorithm(stream: any): Promise<undefined> {
    transformStreamSetBackpressure(stream, false);

    return stream.backpressureChangePromise.promise;
}

// https://streams.spec.whatwg.org/#transform-stream-default-source-cancel
function transformStreamDefaultSourceCancelAlgorithm(
    stream: any,
    reason: unknown,
): Promise<undefined> {
    const controller = stream.controller;

    if (controller.finishPromise !== undefined) {
        return controller.finishPromise.promise;
    }

    const writable = stream.writable;

    controller.finishPromise = newPromise();

    const cancelPromise =
        controller.cancelAlgorithm === undefined
            ? resolvedPromise()
            : controller.cancelAlgorithm(controller, reason);

    transformControllerClearAlgorithms(controller);
    uponPromise(
        cancelPromise,
        () => {
            if (writable.state === WS_ERRORED) {
                controller.finishPromise.reject(writable.storedError);
            } else {
                writableStreamDefaultControllerErrorIfNeeded(writable.controller, reason);
                transformStreamUnblockWrite(stream);
                controller.finishPromise.resolve(undefined);
            }
        },
        (error) => {
            writableStreamDefaultControllerErrorIfNeeded(writable.controller, error);
            transformStreamUnblockWrite(stream);
            controller.finishPromise.reject(error);
        },
    );

    return controller.finishPromise.promise;
}

// Streams for other specifications and trusted extensions

// https://streams.spec.whatwg.org/#transformstream-set-up
// `transform` receives the chunk and an `enqueue` function. It may return a promise.
function createTransformStream(
    transform: (chunk: unknown, controller: any) => unknown,
    flush?: (controller: any) => unknown,
    cancel?: (reason: unknown) => unknown,
): any {
    const stream = createTransformStreamRecord();
    const startPromise = resolvedPromise();

    createObject(TransformStream, stream);
    initializeTransformStream(stream, startPromise, 1, undefined, 0, undefined);

    const controller = createTransformControllerRecord();

    controller.transformAlgorithm = (record: any, chunk: unknown) => {
        try {
            return promiseResolvedWith(transform(chunk, record));
        } catch (error) {
            return promiseRejectedWith(error);
        }
    };

    if (flush !== undefined) {
        controller.flushAlgorithm = (record: any) => {
            try {
                return promiseResolvedWith(flush(record));
            } catch (error) {
                return promiseRejectedWith(error);
            }
        };
    }

    if (cancel !== undefined) {
        controller.cancelAlgorithm = (record: any, reason: unknown) => {
            try {
                return promiseResolvedWith(cancel(reason));
            } catch (error) {
                return promiseRejectedWith(error);
            }
        };
    }

    createObject(TransformStreamDefaultController, controller);
    setUpTransformController(stream, controller);

    return stream;
}

// Native byte streams

// The pull algorithm of a native readable byte stream. A read that the source can satisfy
// immediately completes in the same call. Otherwise the returned promise settles once the
// source is ready, and pulling again reads the stashed result.
function nativeReadablePull(controller: any): Promise<undefined> {
    const stream = controller.stream;
    const handle = stream.native;

    for (;;) {
        const byobRequest = byteControllerGetBYOBRequest(controller);
        let result;

        try {
            result =
                byobRequest === null
                    ? nativeSourceRead(handle, 65536)
                    : nativeSourceReadInto(handle, controller.byobRequest.view);
        } catch (error) {
            return promiseRejectedWith(error);
        }

        if (result === null) {
            byteControllerClose(controller);

            if (controller.pendingPullIntos.length > 0) {
                byteControllerRespond(controller, 0);
            }

            return resolvedPromise();
        }

        if (typeof result === 'number') {
            if (result === 0) {
                continue;
            }

            byteControllerRespond(controller, result);

            return resolvedPromise();
        }

        if (ArrayBufferIsView(result)) {
            byteControllerEnqueue(controller, result);

            return resolvedPromise();
        }

        return transformPromiseWith(result, () => {
            if (stream.state !== READABLE) {
                return undefined;
            }

            return nativeReadablePull(controller);
        });
    }
}

function nativeReadableCancel(controller: any): Promise<undefined> {
    nativeSourceCancel(controller.stream.native);

    return resolvedPromise();
}

// Create a readable byte stream over a native source handle. It never reads ahead: the
// source is only read while a reader waits for bytes.
function finishNativeReadableStream(stream: any): void {
    const finish = stream.nativeFinish;
    stream.nativeFinish = undefined;
    if (finish !== undefined) finish();
}

function abortNativeReadableStream(object: ReadableStream, reason: unknown): void {
    const stream = readableStreamRecord(object);
    if (stream.native === undefined || stream.state !== READABLE) return;
    nativeSourceCancel(stream.native);
    byteControllerError(stream.controller, reason);
}

function createNativeReadableStream(handle: unknown, onFinish?: () => void): ReadableStream {
    const stream = createStreamRecord();
    const controller = createByteControllerRecord();

    stream.native = handle;
    stream.nativeFinish = onFinish;
    controller.pullAlgorithm = nativeReadablePull;
    controller.cancelAlgorithm = nativeReadableCancel;
    createObject(ReadableStream, stream);
    setUpByteController(stream, controller, noStart, 0, undefined);

    return stream.object;
}

function toNativeChunk(chunk: unknown): Uint8Array {
    if (!ArrayBufferIsView(chunk)) {
        // ArrayBuffer chunks are accepted like views of their whole contents.
        try {
            ArrayBufferByteLength(chunk);
        } catch {
            throw new TypeError('The chunk must be an ArrayBuffer or ArrayBufferView');
        }

        return new Uint8Array(ArrayBufferPrototypeSlice(chunk as ArrayBuffer, 0));
    }

    const info = viewInfo(chunk as ArrayBufferView);

    if (isDetached(info.buffer)) {
        throw new TypeError("The chunk's buffer is detached");
    }

    // A copy is required for shared memory, which another agent could change while Rust
    // reads it.
    try {
        ArrayBufferByteLength(info.buffer);
    } catch {
        return new Uint8Array(
            ArrayBufferPrototypeSlice(
                info.buffer,
                info.byteOffset,
                info.byteOffset + info.byteLength,
            ),
        );
    }

    return new Uint8Array(info.buffer, info.byteOffset, info.byteLength);
}

function nativeWritableWrite(controller: any, chunk: unknown): Promise<undefined> {
    try {
        const result = nativeSinkWrite(controller.stream.native, toNativeChunk(chunk));

        return result === undefined ? resolvedPromise() : result;
    } catch (error) {
        return promiseRejectedWith(error);
    }
}

function nativeWritableClose(controller: any): Promise<undefined> {
    try {
        const result = nativeSinkClose(controller.stream.native);

        return result === undefined ? resolvedPromise() : result;
    } catch (error) {
        return promiseRejectedWith(error);
    }
}

function nativeWritableAbort(controller: any): Promise<undefined> {
    nativeSinkAbort(controller.stream.native);

    return resolvedPromise();
}

// Create a writable stream over a native sink handle. Chunks must be buffer sources.
function createNativeWritableStream(handle: unknown, highWaterMark = 1): WritableStream {
    const stream = createWritableStreamRecord();
    const controller = createWritableControllerRecord();

    stream.native = handle;
    controller.writeAlgorithm = nativeWritableWrite;
    controller.closeAlgorithm = nativeWritableClose;
    controller.abortAlgorithm = nativeWritableAbort;
    createObject(WritableStream, stream);
    setUpWritableController(stream, controller, noStart, highWaterMark, undefined);

    return stream.object;
}

// Create a readable byte stream that yields `bytes` once. The view is not copied, so the
// caller must not modify it afterwards.
function createBytesReadableStream(bytes: Uint8Array): ReadableStream {
    let pending: Uint8Array | undefined = bytes;
    const stream = createReadableByteStream(
        noStart,
        (controller: any) => {
            const chunk = pending;

            pending = undefined;

            if (chunk !== undefined && TypedArrayByteLength(chunk) > 0) {
                byteControllerEnqueue(controller, chunk);
            }

            byteControllerClose(controller);

            if (controller.pendingPullIntos.length > 0) {
                byteControllerRespond(controller, 0);
            }

            return resolvedPromise();
        },
        () => {
            pending = undefined;

            return resolvedPromise();
        },
    );

    return stream.object;
}

// Algorithms that other specifications define on streams.

// https://streams.spec.whatwg.org/#is-readable-stream-disturbed
function isReadableStreamDisturbed(stream: ReadableStream): boolean {
    return readableStreamRecord(stream).disturbed;
}

function isReadableStreamLockedObject(stream: ReadableStream): boolean {
    return isReadableStreamLocked(readableStreamRecord(stream));
}

function isReadableStreamErrored(stream: ReadableStream): boolean {
    return readableStreamRecord(stream).state === ERRORED;
}

function isReadableStreamClosed(stream: ReadableStream): boolean {
    return readableStreamRecord(stream).state === CLOSED;
}

function readableStreamStoredError(stream: ReadableStream): unknown {
    return readableStreamRecord(stream).storedError;
}

function readableStreamNativeHandle(stream: ReadableStream): unknown {
    return readableStreamRecord(stream).native;
}

function cancelReadableStream(stream: ReadableStream, reason: unknown): Promise<undefined> {
    return readableStreamCancel(readableStreamRecord(stream), reason);
}

// https://streams.spec.whatwg.org/#readablestream-pipe-through
// Both streams must be unlocked, as they are when another specification creates them.
function pipeThroughTransform(stream: ReadableStream, transform: TransformStream): ReadableStream {
    const record = transformStreamRecord(transform);
    const promise = readableStreamPipeTo(
        readableStreamRecord(stream),
        record.writable,
        false,
        false,
        false,
        undefined,
    );

    setPromiseIsHandledToTrue(promise);

    return record.readable.object;
}

// https://streams.spec.whatwg.org/#readablestream-tee
function teeReadableStream(stream: ReadableStream): [ReadableStream, ReadableStream] {
    const branches = readableStreamTee(readableStreamRecord(stream), true);

    return [branches[0].object, branches[1].object];
}

// https://fetch.spec.whatwg.org/#body-fully-read, using
// https://streams.spec.whatwg.org/#readablestreamdefaultreader-read-all-bytes. The stream
// must not be locked, and it stays locked afterwards. Chunks that are not Uint8Array
// objects reject with a TypeError. The result never shares memory with the source: byte
// streams already transfer their chunks, and chunks of other streams are copied as they are
// read. The steps run as algorithm steps rather than promise reactions, so a `then` getter on
// Object.prototype cannot replace the result.
function readAllBytes(
    stream: ReadableStream,
    successSteps: (bytes: Uint8Array) => void,
    failureSteps: (error: unknown) => void,
): void {
    const record = readableStreamRecord(stream);
    const copyChunks = !record.controller.byte;
    const reader = acquireDefaultReader(record);
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    const readRequest = {
        chunkSteps(chunk: unknown) {
            if (TypedArrayTag(chunk) !== 'Uint8Array') {
                const error = new TypeError('The stream produced a chunk that is not a Uint8Array');

                failureSteps(error);
                uponPromise(readerGenericCancel(reader, error), noop, noop);

                return;
            }

            chunks[chunks.length] = copyChunks
                ? new Uint8Array(chunk as Uint8Array)
                : (chunk as Uint8Array);
            totalLength += TypedArrayByteLength(chunk);
            // Continue in a microtask, so that synchronously available chunks cannot grow
            // the call stack.
            queueMicrotask(() => readableStreamDefaultReaderRead(reader, readRequest));
        },
        closeSteps() {
            if (chunks.length === 1) {
                successSteps(chunks[0]);

                return;
            }

            const bytes = new Uint8Array(totalLength);
            let offset = 0;

            for (let index = 0; index < chunks.length; index++) {
                TypedArraySet(bytes, chunks[index], offset);
                offset += TypedArrayByteLength(chunks[index]);
            }

            successSteps(bytes);
        },
        errorSteps(error: unknown) {
            failureSteps(error);
        },
    };

    readableStreamDefaultReaderRead(reader, readRequest);
}

export const algorithms = ObjectFreeze({
    __proto__: null,
    constructReadableStream,
    readableStreamFrom,
    publicCancel,
    publicGetReader,
    publicPipeThrough,
    publicPipeTo,
    publicTee,
    createAsyncIterator,
    asyncIteratorNext,
    asyncIteratorReturn,
    constructDefaultReader,
    constructBYOBReader,
    readerCancel,
    defaultReaderReadPublic,
    defaultReaderReleaseLock,
    byobReaderReadPublic,
    byobReaderReleaseLock,
    defaultControllerGetDesiredSize,
    defaultControllerClosePublic,
    defaultControllerEnqueuePublic,
    defaultControllerError,
    byteControllerGetBYOBRequest,
    byteControllerGetDesiredSize,
    byteControllerClosePublic,
    byteControllerEnqueuePublic,
    byteControllerError,
    byobRequestRespondPublic,
    byobRequestRespondWithNewViewPublic,
    constructWritableStream,
    writableStreamAbortPublic,
    writableStreamClosePublic,
    acquireWriterObject,
    constructWriter,
    writerGetDesiredSizePublic,
    writerAbortPublic,
    writerClosePublic,
    writerReleaseLockPublic,
    writerWritePublic,
    writableControllerSignal,
    writableControllerErrorPublic,
    constructTransformStream,
    transformControllerDesiredSize,
    transformControllerEnqueuePublic,
    transformControllerErrorPublic,
    transformControllerTerminatePublic,
    convertQueuingStrategyInit,
});

// Algorithms for `tuki:streams/private`.
// Trusted observers must not acquire a reader or writer and block normal use.
// Allocate the completion promise only when an extension observes the stream.
function streamClosedPromise(object: ReadableStream | WritableStream): Promise<undefined> {
    const readable = isReadableStream(object);
    const stream = readable ? readableStreamRecord(object) : writableStreamRecord(object);
    if (stream.state === (readable ? CLOSED : WS_CLOSED)) return resolvedPromise();
    if (stream.state === (readable ? ERRORED : WS_ERRORED)) {
        return promiseRejectedWith(stream.storedError);
    }
    stream.completion ??= newPromise();
    return stream.completion.promise;
}

export const internal = ObjectFreeze({
    __proto__: null,
    streamClosedPromise,
    createReadableStreamFromIterable: (iterable: unknown) =>
        readableStreamFromIterable(iterable).object,
    createNativeReadableStream,
    abortNativeReadableStream,
    createNativeWritableStream,
    createBytesReadableStream,
    createTransformStream,
    transformControllerEnqueue,
    transformControllerError: (controller: any, error: unknown) =>
        transformStreamError(controller.stream, error),
    isReadableStreamDisturbed,
    isReadableStreamLocked: isReadableStreamLockedObject,
    isReadableStreamErrored,
    isReadableStreamClosed,
    readableStreamStoredError,
    readableStreamNativeHandle,
    cancelReadableStream,
    pipeThroughTransform,
    pipeReadableToWritable: (
        source: ReadableStream,
        destination: WritableStream,
        signal: unknown,
    ) =>
        readableStreamPipeTo(
            readableStreamRecord(source),
            writableStreamRecord(destination),
            false,
            false,
            false,
            signal,
        ),
    teeReadableStream,
    readAllBytes,
});
