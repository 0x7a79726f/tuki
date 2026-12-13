// Event-driven Node stream compatibility. Web Streams use their own implementation.
import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { bufferFrom, bufferConcat, bufferSlice, encodingName } from 'tuki:node/buffer';
import { codedError, invalidArgType } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import {
    ReadableStream,
    WritableStream,
    isReadableStream,
    isWritableStream,
    isReadableStreamDisturbed,
    isReadableStreamClosed,
    isReadableStreamErrored,
} from 'tuki:streams/private';

const {
    ArrayPrototypePush,
    ArrayPrototypeShift,
    ArrayPrototypeUnshift,
    ArrayPrototypeSlice,
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectGetOwnPropertyNames,
    ReflectApply,
    Promise: PromiseCtor,
    PromisePrototypeThen,
    PromiseResolve,
    SymbolIterator,
    SymbolAsyncIterator,
    TypedArrayTag,
    TypedArrayLength,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    MathMin,
    NumberIsInteger,
    RangeError,
    TypeError,
    Error,
} = primordials;

const Emitter = EventEmitter as any;
const noop = () => {};
let byteHighWaterMark = 64 * 1024;
let objectHighWaterMark = 16;

export function getDefaultHighWaterMark(objectMode: boolean): number {
    return objectMode ? objectHighWaterMark : byteHighWaterMark;
}
export function setDefaultHighWaterMark(objectMode: boolean, value: number): void {
    if (!NumberIsInteger(value) || value < 0) throw new RangeError('Invalid highWaterMark');
    if (objectMode) objectHighWaterMark = value;
    else byteHighWaterMark = value;
}
function waterMark(options, side, mode) {
    const value =
        options[side + 'HighWaterMark'] ?? options.highWaterMark ?? getDefaultHighWaterMark(mode);
    if (!NumberIsInteger(value) || value < 0) throw new RangeError('Invalid highWaterMark');
    return value;
}
function streamError(code: string, message: string) {
    return codedError(Error, code, message);
}
function chunkSize(chunk, mode: boolean): number {
    return mode ? 1 : typeof chunk === 'string' ? chunk.length : TypedArrayLength(chunk);
}
function bytes(chunk, encoding?) {
    if (typeof chunk === 'string') return bufferFrom(chunk, encoding);
    if (TypedArrayTag(chunk) === 'Uint8Array')
        return bufferFrom(
            TypedArrayBuffer(chunk),
            TypedArrayByteOffset(chunk),
            TypedArrayByteLength(chunk),
        );
    throw invalidArgType('chunk', 'a string, Buffer, or Uint8Array', chunk);
}
function callbackOf(callback) {
    if (callback == null) return noop;
    if (typeof callback !== 'function')
        throw invalidArgType('callback', 'of type function', callback);
    return callback;
}
function schedule(callback) {
    queueNextTick(callback);
}

export class Stream extends Emitter {
    destroyed = false;
    closed = false;
    errored: any = null;
    _readableState: any;
    _writableState: any;
    _emitClose = true;
    _autoDestroy = true;
    _constructed = true;

    constructor(options: any = {}) {
        super();
        this._emitClose = options.emitClose !== false;
        this._autoDestroy = options.autoDestroy !== false;
        if (typeof options.destroy === 'function') this._destroy = options.destroy;
        if (typeof options.construct === 'function') this._construct = options.construct;
        if (typeof this._construct === 'function') {
            this._constructed = false;
            schedule(() => {
                if (this.destroyed) return;
                let done = false;
                const callback = (error) => {
                    if (done) return;
                    done = true;
                    this._constructed = true;
                    if (error) this.destroy(error);
                    else {
                        this._readableState && scheduleRead(this);
                        this._writableState && writeNext(this);
                    }
                };
                try {
                    this._construct(callback);
                } catch (error) {
                    callback(error);
                }
            });
        }
        if (options.signal) attachAbort(options.signal, this);
    }
    declare _construct?: Function;
    _destroy(error, callback) {
        callback(error);
    }

    destroy(error?: any): this {
        if (this.destroyed) return this;
        this.destroyed = true;
        if (error != null) this.errored = error;
        const r = this._readableState;
        if (r) {
            r.queue.length = 0;
            r.length = 0;
        }
        const w = this._writableState;
        if (w) {
            const failure = error ?? streamError('ERR_STREAM_DESTROYED', 'Stream destroyed');
            const pending = ArrayPrototypeSlice(w.queue);
            w.queue.length = 0;
            w.length = 0;
            if (w.active) {
                ArrayPrototypeUnshift(pending, w.active);
                w.active = null;
            }
            for (let i = 0; i < pending.length; i++) {
                const item = pending[i];
                if (!item.done) {
                    item.done = true;
                    schedule(() => item.callback(failure));
                }
            }
            const callbacks = w.endCallbacks;
            w.endCallbacks = [];
            for (let i = 0; i < callbacks.length; i++) schedule(() => callbacks[i](failure));
        }
        let done = false;
        const complete = (failure) => {
            if (done) return;
            done = true;
            if (failure != null) this.errored = failure;
            schedule(() => {
                this.closed = true;
                if (this.errored != null) this.emit('error', this.errored);
                if (this._emitClose) this.emit('close');
            });
        };
        try {
            this._destroy(error ?? null, complete);
        } catch (failure) {
            complete(failure);
        }
        return this;
    }
    pipe(destination: any, options?: any): any {
        if (!this._readableState)
            throw streamError('ERR_STREAM_CANNOT_PIPE', 'Cannot pipe, not readable');
        return pipe(this, destination, options);
    }
}

function autoDestroy(stream) {
    if (
        stream._autoDestroy &&
        (!stream._readableState || stream._readableState.endEmitted) &&
        (!stream._writableState || stream._writableState.finished)
    )
        stream.destroy();
}
function attachAbort(signal, stream) {
    const abort = () => {
        const error = streamError('ABORT_ERR', 'The operation was aborted') as Error & {
            cause: unknown;
        };
        error.name = 'AbortError';
        error.cause = signal.reason;
        stream.destroy(error);
    };
    if (signal.aborted) schedule(abort);
    else {
        signal.addEventListener('abort', abort, { once: true });
        stream.once('close', () => signal.removeEventListener('abort', abort));
    }
}
export function addAbortSignal(signal, stream) {
    attachAbort(signal, stream);
    return stream;
}

function initReadable(stream, options) {
    const mode = !!(options.objectMode || options.readableObjectMode);
    stream._readableState = {
        queue: [],
        length: 0,
        objectMode: mode,
        highWaterMark: waterMark(options, 'readable', mode),
        ended: options.readable === false,
        endEmitted: options.readable === false,
        reading: false,
        flowing: null,
        scheduled: false,
        endScheduled: false,
        readableScheduled: false,
        didRead: false,
        decoder: null,
        encoding: null,
        pipes: [],
        awaitingDrain: [],
    };
    if (typeof options.read === 'function') stream._read = options.read;
    if (options.encoding) stream.setEncoding(options.encoding);
}
function notifyReadable(stream) {
    const s = stream._readableState;
    if (s.readableScheduled || stream.destroyed) return;
    s.readableScheduled = true;
    schedule(() => {
        s.readableScheduled = false;
        if (!stream.destroyed && (s.length || s.ended)) stream.emit('readable');
    });
}
function endReadable(stream) {
    const s = stream._readableState;
    if (s.endScheduled || s.endEmitted || !s.ended || s.length !== 0) return;
    s.endScheduled = true;
    schedule(() => {
        s.endScheduled = false;
        if (stream.destroyed || s.endEmitted || s.length !== 0) return;
        s.endEmitted = true;
        stream.emit('end');
        autoDestroy(stream);
    });
}
function requestRead(stream) {
    const s = stream._readableState;
    if (
        !stream._constructed ||
        stream.destroyed ||
        s.ended ||
        s.reading ||
        (s.length > 0 && s.length >= s.highWaterMark)
    )
        return;
    s.reading = true;
    try {
        stream._read(s.highWaterMark);
    } catch (error) {
        stream.destroy(error);
    }
}
function take(stream, size?: number) {
    const s = stream._readableState;
    if (!s.queue.length) return null;
    if (s.objectMode) {
        s.length--;
        return ArrayPrototypeShift(s.queue);
    }
    let remaining = size === undefined ? s.length : MathMin(size, s.length);
    if (remaining <= 0) return null;
    const parts = [];
    let text = '';
    const count = remaining;
    while (remaining > 0 && s.queue.length) {
        const first = s.queue[0];
        const length = chunkSize(first, false);
        const n = MathMin(length, remaining);
        const piece =
            n === length
                ? first
                : typeof first === 'string'
                  ? primordials.StringPrototypeSlice(first, 0, n)
                  : ReflectApply(bufferSlice, first, [0, n]);
        if (n === length) ArrayPrototypeShift(s.queue);
        else
            s.queue[0] =
                typeof first === 'string'
                    ? primordials.StringPrototypeSlice(first, n)
                    : ReflectApply(bufferSlice, first, [n]);
        if (typeof piece === 'string') text += piece;
        else ArrayPrototypePush(parts, piece);
        remaining -= n;
        s.length -= n;
    }
    if (s.decoder) return text;
    return parts.length === 1 ? parts[0] : bufferConcat(parts, count);
}
function scheduleRead(stream) {
    const s = stream._readableState;
    if (s.scheduled || stream.destroyed) return;
    s.scheduled = true;
    schedule(() => {
        s.scheduled = false;
        if (stream.destroyed) return;
        if (s.flowing) {
            while (s.flowing && s.queue.length && !stream.destroyed) {
                const chunk = take(stream, s.objectMode ? 1 : chunkSize(s.queue[0], false));
                s.didRead = true;
                stream.emit('data', chunk);
            }
        }
        if (s.flowing || stream.listenerCount('readable')) requestRead(stream);
        if (s.flowing || s.didRead || stream.listenerCount('readable')) endReadable(stream);
    });
}
function enqueue(stream, chunk, encoding, front) {
    const s = stream._readableState;
    if (stream.destroyed) return false;
    s.reading = false;
    if (chunk === null) {
        if (front) return false;
        if (!s.ended && s.decoder) {
            const tail = s.decoder.end();
            if (tail.length) {
                ArrayPrototypePush(s.queue, tail);
                s.length += tail.length;
            }
        }
        s.ended = true;
        notifyReadable(stream);
        scheduleRead(stream);
        return false;
    }
    if ((!front && s.ended) || (front && s.endEmitted)) {
        stream.destroy(
            streamError(
                front ? 'ERR_STREAM_UNSHIFT_AFTER_END_EVENT' : 'ERR_STREAM_PUSH_AFTER_EOF',
                'Stream has ended',
            ),
        );
        return false;
    }
    if (!s.objectMode) {
        try {
            if (typeof chunk !== 'string' || !s.decoder || encoding !== s.encoding)
                chunk = bytes(chunk, encoding);
            if (s.decoder && typeof chunk !== 'string') chunk = s.decoder.write(chunk);
        } catch (error) {
            stream.destroy(error);
            return false;
        }
    }
    const length = chunkSize(chunk, s.objectMode);
    if (length) {
        if (front) ArrayPrototypeUnshift(s.queue, chunk);
        else ArrayPrototypePush(s.queue, chunk);
        s.length += length;
        notifyReadable(stream);
    }
    scheduleRead(stream);
    return !s.ended && (s.length < s.highWaterMark || s.length === 0);
}

export class Readable extends Stream {
    constructor(options: any = {}) {
        super(options);
        initReadable(this, options);
    }
    _read(size) {
        this.destroy(streamError('ERR_METHOD_NOT_IMPLEMENTED', '_read() is not implemented'));
    }
    get readable() {
        const s = this._readableState;
        return !this.destroyed && !s.endEmitted;
    }
    get readableEnded() {
        return this._readableState.endEmitted;
    }
    get readableAborted() {
        return this.destroyed && !this.readableEnded;
    }
    get readableDidRead() {
        return this._readableState.didRead;
    }
    get readableFlowing() {
        return this._readableState.flowing;
    }
    get readableLength() {
        return this._readableState.length;
    }
    get readableHighWaterMark() {
        return this._readableState.highWaterMark;
    }
    get readableObjectMode() {
        return this._readableState.objectMode;
    }
    get readableEncoding() {
        return this._readableState.encoding;
    }
    push(chunk, encoding?) {
        return enqueue(this, chunk, encoding, false);
    }
    unshift(chunk, encoding?) {
        return enqueue(this, chunk, encoding, true);
    }
    read(size?: number): any {
        const s = this._readableState;
        if (this.destroyed) return null;
        if (size === 0) {
            requestRead(this);
            endReadable(this);
            return null;
        }
        if (!s.objectMode && size !== undefined && size > s.length && !s.ended) {
            if (size > s.highWaterMark) s.highWaterMark = size;
            requestRead(this);
            if (size > s.length && !s.ended) return null;
        }
        if (!s.queue.length) requestRead(this);
        const chunk = take(this, size);
        if (chunk !== null) {
            s.didRead = true;
            this.emit('data', chunk);
        }
        if (s.length === 0) endReadable(this);
        if (!s.ended && s.length < s.highWaterMark) scheduleRead(this);
        return chunk;
    }
    on(name, listener): this {
        super.on(name, listener);
        if (name === 'data' && this._readableState.flowing !== false) this.resume();
        else if (name === 'readable') {
            this._readableState.flowing = false;
            scheduleRead(this);
            if (this.readableLength || this._readableState.ended) notifyReadable(this);
        }
        return this;
    }
    addListener(name, listener): this {
        return this.on(name, listener);
    }
    pause(): this {
        const s = this._readableState;
        if (s.flowing !== false) {
            s.flowing = false;
            this.emit('pause');
        }
        return this;
    }
    resume(): this {
        const s = this._readableState;
        if (s.flowing !== true) {
            s.flowing = true;
            schedule(() => {
                if (!this.destroyed && s.flowing) this.emit('resume');
            });
        }
        scheduleRead(this);
        return this;
    }
    isPaused() {
        return this._readableState.flowing === false;
    }
    setEncoding(encoding): this {
        const s = this._readableState;
        const decoder = new StringDecoder(encoding);
        let text = '';
        for (let i = 0; i < s.queue.length; i++) text += decoder.write(s.queue[i]);
        s.queue = text ? [text] : [];
        s.length = text.length;
        s.decoder = decoder;
        s.encoding = decoder.encoding;
        return this;
    }
    unpipe(destination?): this {
        const s = this._readableState;
        const pipes = ArrayPrototypeSlice(s.pipes);
        for (let i = 0; i < pipes.length; i++) {
            const record = pipes[i];
            if (destination === undefined || destination === record.destination) record.cleanup();
        }
        return this;
    }
    async *[SymbolAsyncIterator]() {
        let completed = false;
        const stream = this;
        try {
            while (true) {
                if (stream.errored) throw stream.errored;
                const chunk = stream.read();
                if (chunk !== null) {
                    yield chunk;
                    continue;
                }
                if (stream.readableEnded) {
                    completed = true;
                    return;
                }
                if (stream.destroyed)
                    throw streamError('ERR_STREAM_PREMATURE_CLOSE', 'Premature close');
                await new PromiseCtor<void>((resolve, reject) => {
                    const cleanup = () => {
                        stream.removeListener('readable', ready);
                        stream.removeListener('end', ready);
                        stream.removeListener('close', ready);
                        stream.removeListener('error', failed);
                    };
                    const ready = () => {
                        cleanup();
                        resolve();
                    };
                    const failed = (error) => {
                        cleanup();
                        reject(error);
                    };
                    stream.on('readable', ready);
                    stream.on('end', ready);
                    stream.on('close', ready);
                    stream.on('error', failed);
                });
            }
        } finally {
            if (!completed && !stream.destroyed) stream.destroy();
        }
    }
    static from(iterable, options: any = {}): Readable {
        if (typeof iterable === 'string' || TypedArrayTag(iterable) === 'Uint8Array') {
            const value = iterable;
            iterable = [value];
        }
        const factory = iterable?.[SymbolAsyncIterator] ?? iterable?.[SymbolIterator];
        if (typeof factory !== 'function')
            throw invalidArgType('iterable', 'an iterable', iterable);
        const iterator = ReflectApply(factory, iterable, []);
        let finished = false;
        const stream = new Readable({
            objectMode: true,
            ...options,
            read() {
                const self = this;
                async function pull() {
                    const entry = await iterator.next();
                    if (entry.done) {
                        finished = true;
                        self.push(null);
                    } else {
                        const value = await entry.value;
                        if (value === null)
                            throw streamError(
                                'ERR_STREAM_NULL_VALUES',
                                'May not write null values to stream',
                            );
                        self.push(value);
                    }
                }
                PromisePrototypeThen(pull(), undefined, (error) => self.destroy(error));
            },
            destroy(error, callback) {
                if (finished || typeof iterator.return !== 'function') {
                    callback(error);
                    return;
                }
                async function close() {
                    await iterator.return();
                }
                PromisePrototypeThen(close(), () => callback(error), callback);
            },
        });
        return stream;
    }
    static fromWeb(stream, options: any = {}): Readable {
        if (!isReadableStream(stream))
            throw invalidArgType('readableStream', 'a ReadableStream', stream);
        const reader = stream.getReader();
        let released = false;
        function release() {
            if (!released) {
                released = true;
                reader.releaseLock();
            }
        }
        return new Readable({
            ...options,
            read() {
                const self = this;
                PromisePrototypeThen(
                    reader.read(),
                    (entry) => {
                        if (self.destroyed) return;
                        if (entry.done) {
                            release();
                            self.push(null);
                        } else self.push(entry.value);
                    },
                    (error) => self.destroy(error),
                );
            },
            destroy(error, callback) {
                if (released) {
                    callback(error);
                    return;
                }
                PromisePrototypeThen(
                    reader.cancel(error),
                    () => {
                        release();
                        callback(error);
                    },
                    (failure) => {
                        release();
                        callback(error ?? failure);
                    },
                );
            },
        });
    }
    static toWeb(stream: Readable, options?: any): ReadableStream {
        const iterator = stream[SymbolAsyncIterator]();
        return new ReadableStream(
            {
                async pull(controller) {
                    const entry = await iterator.next();
                    if (entry.done) controller.close();
                    else controller.enqueue(entry.value);
                },
                async cancel() {
                    await iterator.return(undefined);
                },
            },
            options?.strategy,
        );
    }
    static isDisturbed(stream) {
        return isReadableStream(stream)
            ? isReadableStreamDisturbed(stream)
            : !!(stream?.readableDidRead || stream?.readableAborted);
    }
}

function removeItem(array, item) {
    for (let i = 0; i < array.length; i++) {
        if (array[i] === item) {
            primordials.ArrayPrototypeSplice(array, i, 1);
            return;
        }
    }
}
function pipe(source, destination, options) {
    const s = source._readableState;
    const record = { destination, cleanup };
    function cleanup() {
        if (!primordials.ArrayPrototypeIncludes(s.pipes, record)) return;
        removeItem(s.pipes, record);
        removeItem(s.awaitingDrain, record);
        source.removeListener('data', data);
        source.removeListener('end', end);
        source.removeListener('close', cleanup);
        destination.removeListener('drain', drain);
        destination.removeListener('close', cleanup);
        destination.removeListener('finish', cleanup);
        destination.removeListener('error', failed);
        destination.emit('unpipe', source);
        if (!s.pipes.length && !source.listenerCount('data')) source.pause();
        else if (!s.awaitingDrain.length) source.resume();
    }
    function data(chunk) {
        if (!destination.write(chunk)) {
            if (!primordials.ArrayPrototypeIncludes(s.awaitingDrain, record))
                ArrayPrototypePush(s.awaitingDrain, record);
            source.pause();
        }
    }
    function drain() {
        removeItem(s.awaitingDrain, record);
        if (!s.awaitingDrain.length) source.resume();
    }
    function end() {
        if (options?.end !== false) destination.end();
        else cleanup();
    }
    function failed(error) {
        cleanup();
        if (!destination.listenerCount('error')) destination.emit('error', error);
    }
    ArrayPrototypePush(s.pipes, record);
    destination.on('drain', drain);
    destination.on('close', cleanup);
    destination.on('finish', cleanup);
    destination.prependListener('error', failed);
    source.on('end', end);
    source.on('close', cleanup);
    source.on('data', data);
    destination.emit('pipe', source);
    if (s.endEmitted) schedule(end);
    else source.resume();
    return destination;
}

function initWritable(stream, options) {
    const mode = !!(options.objectMode || options.writableObjectMode);
    stream._writableState = {
        queue: [],
        active: null,
        length: 0,
        objectMode: mode,
        highWaterMark: waterMark(options, 'writable', mode),
        ending: options.writable === false,
        finished: options.writable === false,
        finalizing: false,
        needDrain: false,
        corked: 0,
        endCallbacks: [],
        decodeStrings: options.decodeStrings !== false,
        defaultEncoding: encodingName(options.defaultEncoding),
    };
    if (typeof options.write === 'function') stream._write = options.write;
    if (typeof options.final === 'function') stream._final = options.final;
}
function finishWritable(stream) {
    const s = stream._writableState;
    if (
        !stream._constructed ||
        stream.destroyed ||
        !s.ending ||
        s.finished ||
        s.finalizing ||
        s.active ||
        s.queue.length
    )
        return;
    s.finalizing = true;
    const complete = (error) => {
        if (stream.destroyed || s.finished) return;
        if (error) {
            stream.destroy(error);
            return;
        }
        s.finished = true;
        stream.emit('prefinish');
        const callbacks = s.endCallbacks;
        s.endCallbacks = [];
        for (let i = 0; i < callbacks.length; i++) callbacks[i]();
        stream.emit('finish');
        autoDestroy(stream);
    };
    schedule(() => {
        if (stream.destroyed) return;
        let done = false;
        const callback = (error) => {
            if (!done) {
                done = true;
                schedule(() => complete(error));
            }
        };
        try {
            stream._final(callback);
        } catch (error) {
            callback(error);
        }
    });
}
function writeNext(stream) {
    const s = stream._writableState;
    if (!stream._constructed || stream.destroyed || s.active || s.corked) return;
    const item = ArrayPrototypeShift(s.queue);
    if (!item) {
        finishWritable(stream);
        return;
    }
    s.active = item;
    let synchronous = true;
    let called = false;
    const done = (error) => {
        if (called) return;
        called = true;
        const complete = () => {
            if (item.done) return;
            item.done = true;
            s.active = null;
            s.length -= item.length;
            if (error) {
                item.callback(error);
                stream.destroy(error);
                return;
            }
            if (s.needDrain && s.length === 0 && !s.ending) {
                s.needDrain = false;
                stream.emit('drain');
            }
            item.callback();
            writeNext(stream);
        };
        if (synchronous) schedule(complete);
        else complete();
    };
    try {
        stream._write(item.chunk, item.encoding, done);
    } catch (error) {
        done(error);
    }
    synchronous = false;
}
export class Writable extends Stream {
    constructor(options: any = {}) {
        super(options);
        initWritable(this, options);
    }
    _write(chunk, encoding, callback) {
        callback(streamError('ERR_METHOD_NOT_IMPLEMENTED', '_write() is not implemented'));
    }
    _final(callback) {
        callback();
    }
    get writable() {
        const s = this._writableState;
        return !this.destroyed && !s.ending;
    }
    get writableEnded() {
        return this._writableState.ending;
    }
    get writableFinished() {
        return this._writableState.finished;
    }
    get writableAborted() {
        return this.destroyed && !this.writableFinished;
    }
    get writableLength() {
        return this._writableState.length;
    }
    get writableHighWaterMark() {
        return this._writableState.highWaterMark;
    }
    get writableObjectMode() {
        return this._writableState.objectMode;
    }
    get writableNeedDrain() {
        return this._writableState.needDrain;
    }
    get writableCorked() {
        return this._writableState.corked;
    }
    write(chunk, encoding?, callback?): boolean {
        const s = this._writableState;
        if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        callback = callbackOf(callback);
        if (chunk === null)
            throw streamError('ERR_STREAM_NULL_VALUES', 'May not write null values to stream');
        if (s.ending || this.destroyed) {
            const error = streamError(
                s.ending ? 'ERR_STREAM_WRITE_AFTER_END' : 'ERR_STREAM_DESTROYED',
                'Cannot write to stream',
            );
            schedule(() => callback(error));
            if (!this.destroyed) this.destroy(error);
            return false;
        }
        encoding ??= s.defaultEncoding;
        if (!s.objectMode) {
            if (typeof chunk !== 'string' || s.decodeStrings) {
                chunk = bytes(chunk, encoding);
                encoding = 'buffer';
            } else encodingName(encoding);
        }
        const length = chunkSize(chunk, s.objectMode);
        s.length += length;
        ArrayPrototypePush(s.queue, { chunk, encoding, length, callback, done: false });
        const ok = s.length < s.highWaterMark;
        if (!ok) s.needDrain = true;
        writeNext(this);
        return ok;
    }
    end(chunk?, encoding?, callback?): this {
        const s = this._writableState;
        if (typeof chunk === 'function') {
            callback = chunk;
            chunk = undefined;
        } else if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        if (chunk !== undefined && chunk !== null) this.write(chunk, encoding);
        if (callback !== undefined) {
            callback = callbackOf(callback);
            if (s.finished) schedule(callback);
            else if (this.destroyed)
                schedule(() =>
                    callback(
                        this.errored ?? streamError('ERR_STREAM_DESTROYED', 'Stream destroyed'),
                    ),
                );
            else ArrayPrototypePush(s.endCallbacks, callback);
        }
        s.ending = true;
        s.corked = 0;
        writeNext(this);
        return this;
    }
    cork(): void {
        this._writableState.corked++;
    }
    uncork(): void {
        const s = this._writableState;
        if (s.corked) s.corked--;
        writeNext(this);
    }
    setDefaultEncoding(encoding): this {
        this._writableState.defaultEncoding = encodingName(encoding);
        return this;
    }
    static fromWeb(stream, options: any = {}): Writable {
        if (!isWritableStream(stream))
            throw invalidArgType('writableStream', 'a WritableStream', stream);
        return new Writable({ ...options, ...webWriterOptions(stream) });
    }
    static toWeb(stream: Writable): WritableStream {
        return new WritableStream({
            write(chunk) {
                return new PromiseCtor<void>((resolve, reject) => {
                    const failed = (error) => reject(error);
                    stream.once('error', failed);
                    stream.write(chunk, (error) => {
                        stream.removeListener('error', failed);
                        if (error) {
                            stream.once('error', noop);
                            reject(error);
                        } else resolve();
                    });
                });
            },
            close() {
                return new PromiseCtor<void>((resolve, reject) => {
                    const failed = (error) => reject(error);
                    stream.once('error', failed);
                    stream.end((error) => {
                        stream.removeListener('error', failed);
                        if (error) {
                            stream.once('error', noop);
                            reject(error);
                        } else resolve();
                    });
                });
            },
            abort(reason) {
                return new PromiseCtor<void>((resolve) => {
                    if (stream.closed) {
                        resolve();
                        return;
                    }
                    stream.once('error', noop);
                    stream.once('close', resolve);
                    stream.destroy(reason);
                });
            },
        });
    }
}

function webWriterOptions(stream: WritableStream) {
    const writer = stream.getWriter();
    let released = false;
    function release() {
        if (!released) {
            released = true;
            writer.releaseLock();
        }
    }
    return {
        write(chunk, encoding, callback) {
            PromisePrototypeThen(writer.write(chunk), () => callback(), callback);
        },
        final(callback) {
            PromisePrototypeThen(
                writer.close(),
                () => {
                    release();
                    callback();
                },
                (error) => {
                    release();
                    callback(error);
                },
            );
        },
        destroy(error, callback) {
            if (released) {
                callback(error);
                return;
            }
            PromisePrototypeThen(
                writer.abort(error),
                () => {
                    release();
                    callback(error);
                },
                (failure) => {
                    release();
                    callback(error ?? failure);
                },
            );
        },
    };
}

export class Duplex extends Readable {
    allowHalfOpen: boolean;
    constructor(options: any = {}) {
        super(options);
        initWritable(this, options);
        this.allowHalfOpen = options.allowHalfOpen !== false;
        if (!this.allowHalfOpen)
            this.once('end', () => {
                if (!this.writableEnded) this.end();
            });
    }
    static fromWeb(pair, options: any = {}): Duplex {
        if (!isReadableStream(pair?.readable) || !isWritableStream(pair?.writable)) {
            throw invalidArgType('pair', 'a readable/writable Web Stream pair', pair);
        }
        const reader = pair.readable.getReader();
        const writer = webWriterOptions(pair.writable);
        let released = false;
        function release() {
            if (!released) {
                released = true;
                reader.releaseLock();
            }
        }
        return new Duplex({
            ...options,
            ...writer,
            read() {
                const self = this;
                PromisePrototypeThen(
                    reader.read(),
                    (entry) => {
                        if (self.destroyed) return;
                        if (entry.done) {
                            release();
                            self.push(null);
                        } else self.push(entry.value);
                    },
                    (error) => self.destroy(error),
                );
            },
            destroy(error, callback) {
                const finish = (failure) => writer.destroy(error ?? failure, callback);
                if (released) {
                    finish(error);
                    return;
                }
                PromisePrototypeThen(
                    reader.cancel(error),
                    () => {
                        release();
                        finish(error);
                    },
                    (failure) => {
                        release();
                        finish(failure);
                    },
                );
            },
        });
    }
    static toWeb(stream: Duplex): any {
        return { readable: Readable.toWeb(stream), writable: Writable.toWeb(stream) };
    }
}
export interface Duplex extends Writable {}
const writableKeys = ObjectGetOwnPropertyNames(Writable.prototype);
for (let i = 0; i < writableKeys.length; i++) {
    const key = writableKeys[i];
    if (key !== 'constructor')
        ObjectDefineProperty(
            Duplex.prototype,
            key,
            ObjectGetOwnPropertyDescriptor(Writable.prototype, key)!,
        );
}

export class Transform extends Duplex {
    #pendingWrite: Function | null = null;
    constructor(options: any = {}) {
        super(options);
        if (typeof options.transform === 'function') this._transform = options.transform;
        if (typeof options.flush === 'function') this._flush = options.flush;
    }
    _transform(chunk, encoding, callback) {
        callback(streamError('ERR_METHOD_NOT_IMPLEMENTED', '_transform() is not implemented'));
    }
    _flush(callback) {
        callback();
    }
    _read(size) {
        const callback = this.#pendingWrite;
        this.#pendingWrite = null;
        if (callback) callback();
    }
    _write(chunk, encoding, callback) {
        let called = false;
        const done = (error?, value?) => {
            if (called) return;
            called = true;
            if (error) {
                callback(error);
                return;
            }
            if (value !== undefined && value !== null && !this.push(value))
                this.#pendingWrite = callback;
            else callback();
        };
        try {
            this._transform(chunk, encoding, done);
        } catch (error) {
            done(error);
        }
    }
    _final(callback) {
        let called = false;
        const done = (error?, value?) => {
            if (called) return;
            called = true;
            if (error) {
                callback(error);
                return;
            }
            if (value !== undefined && value !== null) this.push(value);
            this.push(null);
            callback();
        };
        try {
            this._flush(done);
        } catch (error) {
            done(error);
        }
    }
}
export class PassThrough extends Transform {
    _transform(chunk, encoding, callback) {
        callback(null, chunk);
    }
}
export function isReadable(stream) {
    return isReadableStream(stream)
        ? !isReadableStreamClosed(stream) && !isReadableStreamErrored(stream)
        : typeof stream?.readable === 'boolean'
          ? stream.readable
          : null;
}
export function isWritable(stream) {
    return typeof stream?.writable === 'boolean'
        ? stream.writable
        : isWritableStream(stream)
          ? null
          : null;
}
export function isErrored(stream) {
    return isReadableStream(stream) ? isReadableStreamErrored(stream) : stream?.errored != null;
}
export function isDestroyed(stream) {
    return stream?.destroyed === true;
}
