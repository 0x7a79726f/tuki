// The interfaces of the Streams Standard: https://streams.spec.whatwg.org/
//
// Bootstrap evaluates this module to define the globals, so it holds only the interface
// objects. Each object keeps its internal slots in a record, and `tuki:streams/algorithms`
// operates on those records. Members load the algorithms on first use, before reading any
// argument, so first calls convert arguments in the same order as later calls.
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { streamMarkUncloneable } from 'tuki:streams/ops';
import { defineInterface, illegalConstructor, illegalInvocation } from 'tuki:webidl/interfaces';

type Algorithms = (typeof import('tuki:streams/algorithms'))['algorithms'];

const {
    ObjectDefineProperty,
    ObjectSetPrototypeOf,
    PromiseReject,
    ReflectDeleteProperty,
    AsyncIteratorPrototype,
    SymbolAsyncIterator,
} = primordials;

const loadAlgorithms =
    lazyModule<typeof import('tuki:streams/algorithms')>('tuki:streams/algorithms');
let algorithmsCache: Algorithms | undefined;

export function algorithms(): Algorithms {
    algorithmsCache ??= loadAlgorithms().algorithms;

    return algorithmsCache;
}

// The record of an object that the algorithms are constructing. Constructors take it instead
// of converting arguments. It is set only while `createObject()` runs an intrinsic
// constructor, so user code can never observe it.
let pendingRecord: any = undefined;

export function createObject(Interface: new (...args: any[]) => object, record: any): any {
    pendingRecord = record;

    try {
        return new Interface();
    } finally {
        pendingRecord = undefined;
    }
}

function takePendingRecord(): any {
    const record = pendingRecord;

    pendingRecord = undefined;

    return record;
}

// Promise-returning operations report every exception, including failed brand checks and
// argument conversions, as a rejected promise.
function rejection(error: unknown): Promise<never> {
    return PromiseReject(error);
}

// Brand checks that return the record. They are assigned by static blocks, which can read
// the private fields.
export let readableStreamRecord: (value: unknown) => any;
export let isReadableStream: (value: unknown) => value is ReadableStream;
export let defaultReaderRecord: (value: unknown) => any;
export let byobReaderRecord: (value: unknown) => any;
export let defaultControllerRecord: (value: unknown) => any;
export let byteControllerRecord: (value: unknown) => any;
export let byobRequestRecord: (value: unknown) => any;
export let writableStreamRecord: (value: unknown) => any;
export let isWritableStream: (value: unknown) => value is WritableStream;
export let writerRecord: (value: unknown) => any;
export let writableControllerRecord: (value: unknown) => any;
export let transformStreamRecord: (value: unknown) => any;
export let transformControllerRecord: (value: unknown) => any;
let iteratorRecord: (value: unknown) => any;
let byteLengthStrategyRecord: (value: unknown) => any;
let countStrategyRecord: (value: unknown) => any;

function brand(name: string): (value: unknown) => never {
    return () => {
        throw illegalInvocation(name);
    };
}

// https://streams.spec.whatwg.org/#rs-class
export class ReadableStream {
    #state: any;

    constructor(underlyingSource: unknown = undefined, strategy: unknown = undefined) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructReadableStream(
            this,
            arguments.length,
            underlyingSource,
            strategy,
        );
    }

    static {
        const fail = brand('ReadableStream');

        isReadableStream = (value): value is ReadableStream =>
            typeof value === 'object' && value !== null && #state in value;
        readableStreamRecord = (value) => (isReadableStream(value) ? value.#state : fail(value));
    }

    static from(asyncIterable: unknown): ReadableStream {
        return algorithms().readableStreamFrom(arguments.length, asyncIterable);
    }

    get locked(): boolean {
        return readableStreamRecord(this).reader !== undefined;
    }

    cancel(reason: unknown = undefined): Promise<undefined> {
        try {
            return algorithms().publicCancel(readableStreamRecord(this), reason);
        } catch (error) {
            return rejection(error);
        }
    }

    getReader(): ReadableStreamDefaultReader;
    getReader(options: { mode: 'byob' }): ReadableStreamBYOBReader;
    getReader(options: unknown): ReadableStreamDefaultReader | ReadableStreamBYOBReader;
    getReader(
        options: unknown = undefined,
    ): ReadableStreamDefaultReader | ReadableStreamBYOBReader {
        const record = readableStreamRecord(this);

        return algorithms().publicGetReader(record, options);
    }

    pipeThrough(transform: unknown, options: unknown = undefined): ReadableStream {
        const record = readableStreamRecord(this);

        return algorithms().publicPipeThrough(record, arguments.length, transform, options);
    }

    pipeTo(destination: unknown, options: unknown = undefined): Promise<undefined> {
        try {
            const record = readableStreamRecord(this);

            return algorithms().publicPipeTo(record, arguments.length, destination, options);
        } catch (error) {
            return rejection(error);
        }
    }

    tee(): ReadableStream[] {
        return algorithms().publicTee(readableStreamRecord(this));
    }

    values(options: unknown = undefined): ReadableStreamAsyncIterator {
        const record = readableStreamRecord(this);

        return createObject(
            ReadableStreamAsyncIterator,
            algorithms().createAsyncIterator(record, options),
        );
    }
}

// https://webidl.spec.whatwg.org/#es-asynchronous-iterator-prototype-object
class ReadableStreamAsyncIterator {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
    }

    static {
        const fail = brand('ReadableStream AsyncIterator');

        iteratorRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    next(): Promise<IteratorResult<unknown>> {
        try {
            return algorithms().asyncIteratorNext(iteratorRecord(this));
        } catch (error) {
            return rejection(error);
        }
    }

    return(value: unknown): Promise<IteratorResult<unknown>> {
        try {
            return algorithms().asyncIteratorReturn(iteratorRecord(this), value);
        } catch (error) {
            return rejection(error);
        }
    }
}

// https://streams.spec.whatwg.org/#default-reader-class
export class ReadableStreamDefaultReader {
    #state: any;

    constructor(stream: unknown) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructDefaultReader(this, arguments.length, stream);
    }

    static {
        const fail = brand('ReadableStreamDefaultReader');

        defaultReaderRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get closed(): Promise<undefined> {
        try {
            return defaultReaderRecord(this).closedPromise;
        } catch (error) {
            return rejection(error);
        }
    }

    cancel(reason: unknown = undefined): Promise<undefined> {
        try {
            return algorithms().readerCancel(defaultReaderRecord(this), reason);
        } catch (error) {
            return rejection(error);
        }
    }

    read(): Promise<ReadableStreamReadResult<unknown>> {
        try {
            return (algorithmsCache ?? algorithms()).defaultReaderReadPublic(
                defaultReaderRecord(this),
            );
        } catch (error) {
            return rejection(error);
        }
    }

    releaseLock(): void {
        algorithms().defaultReaderReleaseLock(defaultReaderRecord(this));
    }
}

// https://streams.spec.whatwg.org/#byob-reader-class
export class ReadableStreamBYOBReader {
    #state: any;

    constructor(stream: unknown) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructBYOBReader(this, arguments.length, stream);
    }

    static {
        const fail = brand('ReadableStreamBYOBReader');

        byobReaderRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get closed(): Promise<undefined> {
        try {
            return byobReaderRecord(this).closedPromise;
        } catch (error) {
            return rejection(error);
        }
    }

    cancel(reason: unknown = undefined): Promise<undefined> {
        try {
            return algorithms().readerCancel(byobReaderRecord(this), reason);
        } catch (error) {
            return rejection(error);
        }
    }

    read(view: unknown, options: unknown = undefined): Promise<ReadableStreamReadResult<unknown>> {
        try {
            const record = byobReaderRecord(this);

            return algorithms().byobReaderReadPublic(record, arguments.length, view, options);
        } catch (error) {
            return rejection(error);
        }
    }

    releaseLock(): void {
        algorithms().byobReaderReleaseLock(byobReaderRecord(this));
    }
}

// https://streams.spec.whatwg.org/#rs-default-controller-class
export class ReadableStreamDefaultController {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
        this.#state.object = this;
    }

    static {
        const fail = brand('ReadableStreamDefaultController');

        defaultControllerRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get desiredSize(): number | null {
        return algorithms().defaultControllerGetDesiredSize(defaultControllerRecord(this));
    }

    close(): void {
        algorithms().defaultControllerClosePublic(defaultControllerRecord(this));
    }

    enqueue(chunk: unknown = undefined): void {
        (algorithmsCache ?? algorithms()).defaultControllerEnqueuePublic(
            defaultControllerRecord(this),
            chunk,
        );
    }

    error(error: unknown = undefined): void {
        algorithms().defaultControllerError(defaultControllerRecord(this), error);
    }
}

// https://streams.spec.whatwg.org/#rbs-controller-class
export class ReadableByteStreamController {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
        this.#state.object = this;
    }

    static {
        const fail = brand('ReadableByteStreamController');

        byteControllerRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get byobRequest(): ReadableStreamBYOBRequest | null {
        return algorithms().byteControllerGetBYOBRequest(byteControllerRecord(this));
    }

    get desiredSize(): number | null {
        return algorithms().byteControllerGetDesiredSize(byteControllerRecord(this));
    }

    close(): void {
        algorithms().byteControllerClosePublic(byteControllerRecord(this));
    }

    enqueue(chunk: unknown): void {
        const record = byteControllerRecord(this);

        algorithms().byteControllerEnqueuePublic(record, arguments.length, chunk);
    }

    error(error: unknown = undefined): void {
        algorithms().byteControllerError(byteControllerRecord(this), error);
    }
}

// https://streams.spec.whatwg.org/#rs-byob-request-class
export class ReadableStreamBYOBRequest {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
        this.#state.object = this;
    }

    static {
        const fail = brand('ReadableStreamBYOBRequest');

        byobRequestRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get view(): ArrayBufferView | null {
        return byobRequestRecord(this).view;
    }

    respond(bytesWritten: unknown): void {
        const record = byobRequestRecord(this);

        algorithms().byobRequestRespondPublic(record, arguments.length, bytesWritten);
    }

    respondWithNewView(view: unknown): void {
        const record = byobRequestRecord(this);

        algorithms().byobRequestRespondWithNewViewPublic(record, arguments.length, view);
    }
}

// https://streams.spec.whatwg.org/#ws-class
export class WritableStream {
    #state: any;

    constructor(underlyingSink: unknown = undefined, strategy: unknown = undefined) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructWritableStream(
            this,
            arguments.length,
            underlyingSink,
            strategy,
        );
    }

    static {
        const fail = brand('WritableStream');

        isWritableStream = (value): value is WritableStream =>
            typeof value === 'object' && value !== null && #state in value;
        writableStreamRecord = (value) => (isWritableStream(value) ? value.#state : fail(value));
    }

    get locked(): boolean {
        return writableStreamRecord(this).writer !== undefined;
    }

    abort(reason: unknown = undefined): Promise<undefined> {
        try {
            return algorithms().writableStreamAbortPublic(writableStreamRecord(this), reason);
        } catch (error) {
            return rejection(error);
        }
    }

    close(): Promise<undefined> {
        try {
            return algorithms().writableStreamClosePublic(writableStreamRecord(this));
        } catch (error) {
            return rejection(error);
        }
    }

    getWriter(): WritableStreamDefaultWriter {
        return algorithms().acquireWriterObject(writableStreamRecord(this));
    }
}

// https://streams.spec.whatwg.org/#default-writer-class
export class WritableStreamDefaultWriter {
    #state: any;

    constructor(stream: unknown) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructWriter(this, arguments.length, stream);
    }

    static {
        const fail = brand('WritableStreamDefaultWriter');

        writerRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get closed(): Promise<undefined> {
        try {
            return writerRecord(this).closedPromise;
        } catch (error) {
            return rejection(error);
        }
    }

    get desiredSize(): number | null {
        return algorithms().writerGetDesiredSizePublic(writerRecord(this));
    }

    get ready(): Promise<undefined> {
        try {
            return writerRecord(this).readyPromise;
        } catch (error) {
            return rejection(error);
        }
    }

    abort(reason: unknown = undefined): Promise<undefined> {
        try {
            return algorithms().writerAbortPublic(writerRecord(this), reason);
        } catch (error) {
            return rejection(error);
        }
    }

    close(): Promise<undefined> {
        try {
            return algorithms().writerClosePublic(writerRecord(this));
        } catch (error) {
            return rejection(error);
        }
    }

    releaseLock(): void {
        algorithms().writerReleaseLockPublic(writerRecord(this));
    }

    write(chunk: unknown = undefined): Promise<undefined> {
        try {
            return (algorithmsCache ?? algorithms()).writerWritePublic(writerRecord(this), chunk);
        } catch (error) {
            return rejection(error);
        }
    }
}

// https://streams.spec.whatwg.org/#ws-default-controller-class
export class WritableStreamDefaultController {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
        this.#state.object = this;
    }

    static {
        const fail = brand('WritableStreamDefaultController');

        writableControllerRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get signal(): AbortSignal {
        return algorithms().writableControllerSignal(writableControllerRecord(this));
    }

    error(error: unknown = undefined): void {
        algorithms().writableControllerErrorPublic(writableControllerRecord(this), error);
    }
}

// https://streams.spec.whatwg.org/#ts-class
export class TransformStream {
    #state: any;

    constructor(
        transformer: unknown = undefined,
        writableStrategy: unknown = undefined,
        readableStrategy: unknown = undefined,
    ) {
        streamMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = takePendingRecord();
            this.#state.object = this;

            return;
        }

        this.#state = algorithms().constructTransformStream(
            this,
            arguments.length,
            transformer,
            writableStrategy,
            readableStrategy,
        );
    }

    static {
        const fail = brand('TransformStream');

        transformStreamRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get readable(): ReadableStream {
        return transformStreamRecord(this).readable.object;
    }

    get writable(): WritableStream {
        return transformStreamRecord(this).writable.object;
    }
}

// https://streams.spec.whatwg.org/#ts-default-controller-class
export class TransformStreamDefaultController {
    #state: any;

    constructor() {
        streamMarkUncloneable(this);
        if (pendingRecord === undefined) {
            throw illegalConstructor();
        }

        this.#state = takePendingRecord();
        this.#state.object = this;
    }

    static {
        const fail = brand('TransformStreamDefaultController');

        transformControllerRecord = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? value.#state
                : fail(value);
    }

    get desiredSize(): number | null {
        return algorithms().transformControllerDesiredSize(transformControllerRecord(this));
    }

    enqueue(chunk: unknown = undefined): void {
        (algorithmsCache ?? algorithms()).transformControllerEnqueuePublic(
            transformControllerRecord(this),
            chunk,
        );
    }

    error(reason: unknown = undefined): void {
        algorithms().transformControllerErrorPublic(transformControllerRecord(this), reason);
    }

    terminate(): void {
        algorithms().transformControllerTerminatePublic(transformControllerRecord(this));
    }
}

// The size functions are created once per realm and are not constructors:
// https://streams.spec.whatwg.org/#byte-length-queuing-strategy-size-function
const sizeFunctions = {
    size(chunk: any): number {
        return chunk.byteLength;
    },
    count(): number {
        return 1;
    },
};

ObjectDefineProperty(sizeFunctions.count, 'name', {
    __proto__: null,
    value: 'size',
} as PropertyDescriptor);

// https://streams.spec.whatwg.org/#blqs-class
export class ByteLengthQueuingStrategy {
    #highWaterMark: number;

    constructor(init: unknown) {
        this.#highWaterMark = algorithms().convertQueuingStrategyInit(
            arguments.length,
            init,
            'ByteLengthQueuingStrategy',
        );
    }

    static {
        const fail = brand('ByteLengthQueuingStrategy');

        byteLengthStrategyRecord = (value) =>
            typeof value === 'object' && value !== null && #highWaterMark in value
                ? value.#highWaterMark
                : fail(value);
    }

    get highWaterMark(): number {
        return byteLengthStrategyRecord(this);
    }

    get size(): (chunk: ArrayBufferView) => number {
        byteLengthStrategyRecord(this);

        return sizeFunctions.size;
    }
}

// https://streams.spec.whatwg.org/#cqs-class
export class CountQueuingStrategy {
    #highWaterMark: number;

    constructor(init: unknown) {
        this.#highWaterMark = algorithms().convertQueuingStrategyInit(
            arguments.length,
            init,
            'CountQueuingStrategy',
        );
    }

    static {
        const fail = brand('CountQueuingStrategy');

        countStrategyRecord = (value) =>
            typeof value === 'object' && value !== null && #highWaterMark in value
                ? value.#highWaterMark
                : fail(value);
    }

    get highWaterMark(): number {
        return countStrategyRecord(this);
    }

    get size(): () => number {
        countStrategyRecord(this);

        return sizeFunctions.count;
    }
}

// The asynchronous iterator prototype inherits from %AsyncIteratorPrototype%, and
// `values` and @@asyncIterator are the same function.
ObjectSetPrototypeOf(ReadableStreamAsyncIterator.prototype, AsyncIteratorPrototype);
ObjectDefineProperty(ReadableStream.prototype, SymbolAsyncIterator, {
    __proto__: null,
    value: ReadableStream.prototype.values,
    writable: true,
    enumerable: false,
    configurable: true,
} as PropertyDescriptor);
// Web IDL asynchronous iterator prototypes have no constructor property.
ReflectDeleteProperty(ReadableStreamAsyncIterator.prototype, 'constructor');

defineInterface(ReadableStream.prototype, 'ReadableStream', [
    'locked',
    'cancel',
    'getReader',
    'pipeThrough',
    'pipeTo',
    'tee',
    'values',
]);
defineInterface(ReadableStreamAsyncIterator.prototype, 'ReadableStream AsyncIterator', [
    'next',
    'return',
]);
defineInterface(ReadableStreamDefaultReader.prototype, 'ReadableStreamDefaultReader', [
    'closed',
    'cancel',
    'read',
    'releaseLock',
]);
defineInterface(ReadableStreamBYOBReader.prototype, 'ReadableStreamBYOBReader', [
    'closed',
    'cancel',
    'read',
    'releaseLock',
]);
defineInterface(ReadableStreamDefaultController.prototype, 'ReadableStreamDefaultController', [
    'desiredSize',
    'close',
    'enqueue',
    'error',
]);
defineInterface(ReadableByteStreamController.prototype, 'ReadableByteStreamController', [
    'byobRequest',
    'desiredSize',
    'close',
    'enqueue',
    'error',
]);
defineInterface(ReadableStreamBYOBRequest.prototype, 'ReadableStreamBYOBRequest', [
    'view',
    'respond',
    'respondWithNewView',
]);
defineInterface(WritableStream.prototype, 'WritableStream', [
    'locked',
    'abort',
    'close',
    'getWriter',
]);
defineInterface(WritableStreamDefaultWriter.prototype, 'WritableStreamDefaultWriter', [
    'closed',
    'desiredSize',
    'ready',
    'abort',
    'close',
    'releaseLock',
    'write',
]);
defineInterface(WritableStreamDefaultController.prototype, 'WritableStreamDefaultController', [
    'signal',
    'error',
]);
defineInterface(TransformStream.prototype, 'TransformStream', ['readable', 'writable']);
defineInterface(TransformStreamDefaultController.prototype, 'TransformStreamDefaultController', [
    'desiredSize',
    'enqueue',
    'error',
    'terminate',
]);
defineInterface(ByteLengthQueuingStrategy.prototype, 'ByteLengthQueuingStrategy', [
    'highWaterMark',
    'size',
]);
defineInterface(CountQueuingStrategy.prototype, 'CountQueuingStrategy', ['highWaterMark', 'size']);

ObjectDefineProperty(ReadableStream, 'from', {
    __proto__: null,
    enumerable: true,
} as PropertyDescriptor);
