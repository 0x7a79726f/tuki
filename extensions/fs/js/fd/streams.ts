// File streams use descriptor operations; only the host worker touches the file.
import { primordials } from 'tuki:core/primordials';
import { Readable, Writable } from 'node:stream';
import * as fd from 'tuki:fs/fd_api';
import {
    getValidatedPath,
    getOptions,
    parseFileMode,
    stringToFlags,
    validateCallback,
} from 'tuki:fs/helpers';
import { codedError, invalidArgType, outOfRange } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { emitWarning } from 'tuki:node/process-core';
import { legacyCallable } from 'tuki:node-stream/core';

const {
    Uint8Array,
    TypedArrayByteLength,
    NumberIsSafeInteger,
    MathMin,
    PromiseResolve,
    PromiseWithResolvers,
    PromisePrototypeThen,
    ObjectDefineProperties,
    ObjectDefineProperty,
    ReflectApply,
    Symbol,
    Error,
} = primordials;
const noop = () => {};

function offset(value: any, name: string): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsSafeInteger(value) || value < 0)
        throw outOfRange(name, 'a non-negative safe integer', value);
    return value;
}

class Resource {
    fd: number | null = null;
    path: string | undefined;
    flags: number;
    mode: number;
    // The values as given, which Node exposes on the stream.
    flagsOption: string | number;
    modeOption: number;
    autoClose: boolean;
    handle: any;
    #opening: Promise<number> | undefined;
    #openStarted = false;
    #beforeOpen: { promise: Promise<void>; resolve: () => void } | undefined;
    #busy: Promise<unknown> = PromiseResolve(undefined);
    #closing: Promise<void> | undefined;

    constructor(path: any, options: any, defaultFlags: string) {
        this.flagsOption = options.flags ?? defaultFlags;
        this.flags = stringToFlags(this.flagsOption);
        this.mode = parseFileMode(options.mode, 'mode', 0o666);
        this.modeOption = options.mode ?? 0o666;
        this.autoClose = options.autoClose !== false;
        if (options.fd !== undefined && options.fd !== null) {
            if (typeof options.fd === 'object' && typeof options.fd.close === 'function') {
                this.handle = options.fd;
                this.fd = fd.descriptor(this.handle.fd);
            } else this.fd = fd.descriptor(options.fd);
        } else this.path = getValidatedPath(path);
    }

    async open(stream: any): Promise<void> {
        this.#openStarted = true;
        try {
            if (this.fd !== null) return;
            this.#opening = fd.openAsync(this.path, this.flags, this.mode);
            const id = await this.#opening;
            this.fd = id;
            if (!stream.destroyed) {
                stream.emit('open', id);
                stream.emit('ready');
            }
        } finally {
            this.#beforeOpen?.resolve();
        }
    }

    #track<T>(work: Promise<T>): Promise<T> {
        this.#busy = PromisePrototypeThen(work, noop, noop);
        return work;
    }

    read(buffer: Uint8Array, count: number, position: number | null): Promise<number> {
        const work = this.handle
            ? PromisePrototypeThen(
                  this.handle.read(buffer, 0, count, position),
                  (result) => result.bytesRead,
              )
            : fd.readAsync(this.fd, buffer, 0, count, position);
        return this.#track(work);
    }

    write(
        buffer: Uint8Array,
        start: number,
        count: number,
        position: number | null,
    ): Promise<number> {
        const work = this.handle
            ? PromisePrototypeThen(
                  this.handle.write(buffer, start, count, position),
                  (result) => result.bytesWritten,
              )
            : fd.writeAsync(this.fd, buffer, start, count, position);
        return this.#track(work);
    }

    sync(): Promise<void> {
        return this.#track(this.handle ? this.handle.sync() : fd.fsyncAsync(this.fd));
    }

    close(force = false): Promise<void> {
        if (!this.autoClose && !force) return PromiseResolve(undefined);
        if (this.#closing !== undefined) return this.#closing;
        this.#closing = (async () => {
            // close() can be called before the scheduled stream constructor runs.
            if (!this.#openStarted) {
                this.#beforeOpen ??= PromiseWithResolvers();
                await this.#beforeOpen.promise;
            }
            if (this.#opening !== undefined) {
                try {
                    this.fd = await this.#opening;
                } catch {
                    return;
                }
            }
            await this.#busy;
            const id = this.fd;
            this.fd = null;
            if (id === null) return;
            if (this.handle) await this.handle.close();
            else await fd.closeAsync(id);
        })();
        return this.#closing;
    }
}

function finish(promise: Promise<unknown>, callback: Function, error?: unknown) {
    PromisePrototypeThen(
        promise,
        () => callback(error),
        (failure) => callback(error ?? failure),
    );
}

// Symbol-keyed state rather than private fields, so legacy `ReadStream.call(this)`
// instances work too.
const kState = Symbol('kState');

interface FileStreamState {
    resource: Resource;
    position: number | null;
    forceClose: boolean;
    end: number;
    limitPosition: number;
    flush: boolean;
}

function state(stream: any): FileStreamState {
    return stream[kState];
}

// Node exposes these as plain properties. Patched open() methods from graceful-fs and
// older Node versions read the path, flags and mode and assign the descriptor.
function defineResourceProperties(stream: any, resource: Resource): void {
    ObjectDefineProperties(stream, {
        fd: {
            get: () => resource.fd,
            set: (value) => {
                resource.fd = value;
            },
            enumerable: true,
            configurable: true,
        },
        path: {
            get: () => resource.path,
            set: (value) => {
                resource.path = value;
            },
            enumerable: true,
            configurable: true,
        },
        flags: {
            get: () => resource.flagsOption,
            set: (value) => {
                resource.flags = stringToFlags(value);
                resource.flagsOption = value;
            },
            enumerable: true,
            configurable: true,
        },
        mode: {
            get: () => resource.modeOption,
            set: (value) => {
                resource.mode = parseFileMode(value, 'mode', 0o666);
                resource.modeOption = value;
            },
            enumerable: true,
            configurable: true,
        },
        autoClose: {
            get: () => resource.autoClose,
            set: (value) => {
                resource.autoClose = value;
            },
            enumerable: true,
            configurable: true,
        },
    });
}

function readStreamSetup(path: any, options: any) {
    options = getOptions(options, {});
    const resource = new Resource(path, options, 'r');
    const start = offset(options.start, 'start');
    const end = options.end === Infinity ? Infinity : (offset(options.end, 'end') ?? Infinity);
    if (start !== undefined && start > end) throw outOfRange('start', '<= end', start);

    return {
        resource,
        start,
        end,
        streamOptions: {
            highWaterMark: options.highWaterMark ?? 64 * 1024,
            encoding: options.encoding,
            autoDestroy: resource.autoClose,
            emitClose: options.emitClose !== false,
            signal: options.signal,
        },
    };
}

function initReadStream(stream: any, setup: ReturnType<typeof readStreamSetup>): void {
    stream[kState] = {
        resource: setup.resource,
        position: setup.start ?? null,
        forceClose: false,
        end: setup.end,
        limitPosition: setup.start ?? 0,
        flush: false,
    };
    defineResourceProperties(stream, setup.resource);
    stream.bytesRead = 0;
}

function writeStreamSetup(path: any, options: any) {
    options = getOptions(options, {});
    const resource = new Resource(path, options, 'w');

    return {
        resource,
        start: offset(options.start, 'start'),
        flush: options.flush === true,
        streamOptions: {
            highWaterMark: options.highWaterMark ?? 16 * 1024,
            decodeStrings: true,
            defaultEncoding: options.encoding ?? 'utf8',
            autoDestroy: resource.autoClose,
            emitClose: options.emitClose !== false,
            signal: options.signal,
        },
    };
}

function initWriteStream(stream: any, setup: ReturnType<typeof writeStreamSetup>): void {
    stream[kState] = {
        resource: setup.resource,
        position: setup.start ?? null,
        forceClose: false,
        end: Infinity,
        limitPosition: 0,
        flush: setup.flush,
    };
    defineResourceProperties(stream, setup.resource);
    stream.bytesWritten = 0;
}

let warnedReadOpen = false;
let warnedWriteOpen = false;

// The default open() methods do nothing, as in Node. A replaced method opens the file
// itself and reports through 'open' or 'error' events.
function openReadFs(): void {
    if (warnedReadOpen) return;
    warnedReadOpen = true;
    emitWarning('ReadStream.prototype.open() is deprecated', 'DeprecationWarning', 'DEP0135');
}

function openWriteFs(): void {
    if (warnedWriteOpen) return;
    warnedWriteOpen = true;
    emitWarning('WriteStream.prototype.open() is deprecated', 'DeprecationWarning', 'DEP0135');
}

function construct(stream: any, callback: Function): void {
    if (stream.open !== openReadFs && stream.open !== openWriteFs) {
        // Wait for the replaced open() method to emit 'open' or 'error'.
        const emit = stream.emit;
        stream.emit = function (this: any, ...args: any[]) {
            if (args[0] === 'open') {
                this.emit = emit;
                callback();
                ReflectApply(emit, this, args);
            } else if (args[0] === 'error') {
                this.emit = emit;
                callback(args[1]);
            } else {
                ReflectApply(emit, this, args);
            }
        };
        stream.open();
        return;
    }
    finish(state(stream).resource.open(stream), callback);
}

class ReadStreamImpl extends Readable {
    declare bytesRead: number;
    declare readonly fd: number | null;
    declare readonly path: string | undefined;

    constructor(path: any, options?: any) {
        const setup = readStreamSetup(path, options);
        super(setup.streamOptions);
        initReadStream(this, setup);
    }

    get pending(): boolean {
        return this.fd === null && !this.destroyed;
    }

    _construct(callback: Function): void {
        construct(this, callback);
    }

    _read(size: number): void {
        const count = MathMin(
            size || 1,
            64 * 1024,
            state(this).end - state(this).limitPosition + 1,
        );
        if (count <= 0) {
            this.push(null);
            return;
        }
        const bytes = new Uint8Array(count);
        PromisePrototypeThen(
            state(this).resource.read(bytes, count, state(this).position),
            (n) => {
                if (this.destroyed) return;
                if (n === 0) {
                    this.push(null);
                    return;
                }
                this.bytesRead += n;
                state(this).limitPosition += n;
                if (state(this).position !== null) state(this).position += n;
                this.push(primordials.TypedArraySubarray(bytes, 0, n));
            },
            (error) => this.destroy(error),
        );
    }

    _destroy(error: unknown, callback: Function): void {
        finish(state(this).resource.close(state(this).forceClose), callback, error);
    }

    close(callback?: Function): void {
        if (callback !== undefined) validateCallback(callback);
        state(this).forceClose = true;
        if (this.destroyed) {
            finish(state(this).resource.close(true), callback ?? noop);
            return;
        }
        if (callback !== undefined) {
            if (this._emitClose) this.once('close', callback);
            else finish(state(this).resource.close(true), callback);
        }
        this.destroy();
    }
}

class WriteStreamImpl extends Writable {
    declare bytesWritten: number;
    declare readonly fd: number | null;
    declare readonly path: string | undefined;

    constructor(path: any, options?: any) {
        const setup = writeStreamSetup(path, options);
        super(setup.streamOptions);
        initWriteStream(this, setup);
    }

    get pending(): boolean {
        return this.fd === null && !this.destroyed;
    }

    _construct(callback: Function): void {
        construct(this, callback);
    }

    _write(chunk: Uint8Array, _encoding: string, callback: Function): void {
        const stream = this;
        async function writeAll() {
            const size = TypedArrayByteLength(chunk);
            let start = 0;
            while (start < size && !stream.destroyed) {
                const count = await state(stream).resource.write(
                    chunk,
                    start,
                    size - start,
                    state(stream).position,
                );
                if (count <= 0) throw codedError(Error, 'EIO', 'File write made no progress');
                start += count;
                stream.bytesWritten += count;
                if (state(stream).position !== null) state(stream).position += count;
            }
        }
        finish(writeAll(), callback);
    }

    _final(callback: Function): void {
        if (state(this).flush) finish(state(this).resource.sync(), callback);
        else callback();
    }

    _destroy(error: unknown, callback: Function): void {
        finish(state(this).resource.close(state(this).forceClose), callback, error);
    }

    close(callback?: Function): void {
        if (callback !== undefined) validateCallback(callback);
        state(this).forceClose = true;
        if (this.destroyed) {
            finish(state(this).resource.close(true), callback ?? noop);
            return;
        }
        if (callback !== undefined && this._emitClose) this.once('close', callback);
        const done = () => {
            if (callback !== undefined && !this._emitClose)
                finish(state(this).resource.close(true), callback);
            this.destroy();
        };
        if (this.writableFinished) done();
        else {
            this.once('finish', done);
            this.end();
        }
    }
}

ObjectDefineProperty(ReadStreamImpl.prototype, 'open', {
    value: openReadFs,
    writable: true,
    enumerable: false,
    configurable: true,
});
ObjectDefineProperty(WriteStreamImpl.prototype, 'open', {
    value: openWriteFs,
    writable: true,
    enumerable: false,
    configurable: true,
});

// Node's file stream constructors are functions, so graceful-fs and similar libraries
// can call `fs.ReadStream.apply(this, arguments)` on their own subclass instances.
export const ReadStream = legacyCallable('ReadStream', ReadStreamImpl, Readable, (stream, args) => {
    const setup = readStreamSetup(args[0], args[1]);
    ReflectApply(Readable, stream, [setup.streamOptions]);
    initReadStream(stream, setup);
});
export type ReadStream = ReadStreamImpl;

export const WriteStream = legacyCallable(
    'WriteStream',
    WriteStreamImpl,
    Writable,
    (stream, args) => {
        const setup = writeStreamSetup(args[0], args[1]);
        ReflectApply(Writable, stream, [setup.streamOptions]);
        initWriteStream(stream, setup);
    },
);
export type WriteStream = WriteStreamImpl;

export function createReadStream(path: any, options?: any): ReadStream {
    return new ReadStream(path, options);
}
export function createWriteStream(path: any, options?: any): WriteStream {
    return new WriteStream(path, options);
}
