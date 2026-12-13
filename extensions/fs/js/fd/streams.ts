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

const {
    Uint8Array,
    TypedArrayByteLength,
    NumberIsSafeInteger,
    MathMin,
    PromiseResolve,
    PromiseWithResolvers,
    PromisePrototypeThen,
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
    autoClose: boolean;
    handle: any;
    #opening: Promise<number> | undefined;
    #openStarted = false;
    #beforeOpen: { promise: Promise<void>; resolve: () => void } | undefined;
    #busy: Promise<unknown> = PromiseResolve(undefined);
    #closing: Promise<void> | undefined;

    constructor(path: any, options: any, defaultFlags: string) {
        this.flags = stringToFlags(options.flags ?? defaultFlags);
        this.mode = parseFileMode(options.mode, 'mode', 0o666);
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

export class ReadStream extends Readable {
    #resource: Resource;
    #position: number | null;
    #end: number;
    #limitPosition: number;
    #forceClose = false;
    bytesRead = 0;

    constructor(path: any, options?: any) {
        options = getOptions(options, {});
        const resource = new Resource(path, options, 'r');
        const start = offset(options.start, 'start');
        const end = options.end === Infinity ? Infinity : (offset(options.end, 'end') ?? Infinity);
        if (start !== undefined && start > end) throw outOfRange('start', '<= end', start);
        super({
            highWaterMark: options.highWaterMark ?? 64 * 1024,
            encoding: options.encoding,
            autoDestroy: resource.autoClose,
            emitClose: options.emitClose !== false,
            signal: options.signal,
        });
        this.#resource = resource;
        this.#position = start ?? null;
        this.#limitPosition = start ?? 0;
        this.#end = end;
    }

    get fd(): number | null {
        return this.#resource.fd;
    }
    get path(): string | undefined {
        return this.#resource.path;
    }
    get pending(): boolean {
        return this.fd === null && !this.destroyed;
    }

    _construct(callback: Function): void {
        finish(this.#resource.open(this), callback);
    }

    _read(size: number): void {
        const count = MathMin(size || 1, 64 * 1024, this.#end - this.#limitPosition + 1);
        if (count <= 0) {
            this.push(null);
            return;
        }
        const bytes = new Uint8Array(count);
        PromisePrototypeThen(
            this.#resource.read(bytes, count, this.#position),
            (n) => {
                if (this.destroyed) return;
                if (n === 0) {
                    this.push(null);
                    return;
                }
                this.bytesRead += n;
                this.#limitPosition += n;
                if (this.#position !== null) this.#position += n;
                this.push(primordials.TypedArraySubarray(bytes, 0, n));
            },
            (error) => this.destroy(error),
        );
    }

    _destroy(error: unknown, callback: Function): void {
        finish(this.#resource.close(this.#forceClose), callback, error);
    }

    close(callback?: Function): void {
        if (callback !== undefined) validateCallback(callback);
        this.#forceClose = true;
        if (this.destroyed) {
            finish(this.#resource.close(true), callback ?? noop);
            return;
        }
        if (callback !== undefined) {
            if (this._emitClose) this.once('close', callback);
            else finish(this.#resource.close(true), callback);
        }
        this.destroy();
    }
}

export class WriteStream extends Writable {
    #resource: Resource;
    #position: number | null;
    #flush: boolean;
    #forceClose = false;
    bytesWritten = 0;

    constructor(path: any, options?: any) {
        options = getOptions(options, {});
        const resource = new Resource(path, options, 'w');
        const start = offset(options.start, 'start');
        super({
            highWaterMark: options.highWaterMark ?? 16 * 1024,
            decodeStrings: true,
            defaultEncoding: options.encoding ?? 'utf8',
            autoDestroy: resource.autoClose,
            emitClose: options.emitClose !== false,
            signal: options.signal,
        });
        this.#resource = resource;
        this.#position = start ?? null;
        this.#flush = options.flush === true;
    }

    get fd(): number | null {
        return this.#resource.fd;
    }
    get path(): string | undefined {
        return this.#resource.path;
    }
    get pending(): boolean {
        return this.fd === null && !this.destroyed;
    }

    _construct(callback: Function): void {
        finish(this.#resource.open(this), callback);
    }

    _write(chunk: Uint8Array, _encoding: string, callback: Function): void {
        const stream = this;
        async function writeAll() {
            const size = TypedArrayByteLength(chunk);
            let start = 0;
            while (start < size && !stream.destroyed) {
                const count = await stream.#resource.write(
                    chunk,
                    start,
                    size - start,
                    stream.#position,
                );
                if (count <= 0) throw codedError(Error, 'EIO', 'File write made no progress');
                start += count;
                stream.bytesWritten += count;
                if (stream.#position !== null) stream.#position += count;
            }
        }
        finish(writeAll(), callback);
    }

    _final(callback: Function): void {
        if (this.#flush) finish(this.#resource.sync(), callback);
        else callback();
    }

    _destroy(error: unknown, callback: Function): void {
        finish(this.#resource.close(this.#forceClose), callback, error);
    }

    close(callback?: Function): void {
        if (callback !== undefined) validateCallback(callback);
        this.#forceClose = true;
        if (this.destroyed) {
            finish(this.#resource.close(true), callback ?? noop);
            return;
        }
        if (callback !== undefined && this._emitClose) this.once('close', callback);
        const done = () => {
            if (callback !== undefined && !this._emitClose)
                finish(this.#resource.close(true), callback);
            this.destroy();
        };
        if (this.writableFinished) done();
        else {
            this.once('finish', done);
            this.end();
        }
    }
}

export function createReadStream(path: any, options?: any): ReadStream {
    return new ReadStream(path, options);
}
export function createWriteStream(path: any, options?: any): WriteStream {
    return new WriteStream(path, options);
}
