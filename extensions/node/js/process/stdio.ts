import { primordials } from 'tuki:core/primordials';
import { Readable, Writable } from 'tuki:node-stream/core';
import { uvException, isErrorContext } from 'tuki:node/errors';
import { lazyModule } from 'tuki:core/lazy';
import {
    stdioIsTerminal,
    stdioWrite,
    stdioRead,
    stdioRef,
    stdioCancel,
} from 'tuki:node-stream/ops';

const loadTty = lazyModule<typeof import('node:tty')>('node:tty');

const { PromisePrototypeThen, TypedArrayLength, ObjectDefineProperty, Error } = primordials;

function describe(stream: object, fd: number): void {
    ObjectDefineProperty(stream, 'fd', { value: fd, enumerable: true });
    if (stdioIsTerminal(fd)) {
        ObjectDefineProperty(stream, 'isTTY', {
            value: true,
            enumerable: true,
            configurable: true,
        });
    }
}

export class Stdin extends Readable {
    #fd: number;
    #pending: unknown = undefined;
    #referenced = true;
    #paused = false;

    constructor(fd = 0, options: any = {}) {
        super({ ...options, highWaterMark: options.highWaterMark ?? 64 * 1024 });
        this.#fd = fd;
        describe(this, fd);
    }

    _read(size: number): void {
        if (this.#pending !== undefined) return;
        const read = stdioRead(this.#fd, size, this.#referenced && !this.#paused);
        const handle = read[0];
        const promise = read[1];
        this.#pending = handle;
        PromisePrototypeThen(
            promise,
            (chunk) => {
                if (this.#pending !== handle) return;
                this.#pending = undefined;
                if (this.destroyed) return;
                if (chunk === undefined) {
                    this._readableState.reading = false;
                    return;
                }
                this.push(TypedArrayLength(chunk) === 0 ? null : chunk);
            },
            (error) => {
                if (this.#pending !== handle) return;
                this.#pending = undefined;
                if (!this.destroyed) this.destroy(error);
            },
        );
    }

    #updateRef(): void {
        if (this.#pending !== undefined) {
            stdioRef(this.#pending, this.#referenced && !this.#paused);
        }
    }

    ref(): this {
        this.#referenced = true;
        this.#updateRef();
        return this;
    }

    unref(): this {
        this.#referenced = false;
        this.#updateRef();
        return this;
    }

    pause(): this {
        this.#paused = true;
        this.#updateRef();
        return super.pause();
    }

    resume(): this {
        this.#paused = false;
        this.#updateRef();
        return super.resume();
    }

    _destroy(error: unknown, callback: Function): void {
        const pending = this.#pending;
        this.#pending = undefined;
        if (pending !== undefined) stdioCancel(pending);
        callback(error);
    }
}

// Node's stdout and stderr are backed by a libuv handle. Tools such as TypeScript call
// `_handle.setBlocking(true)` so that pipe output is complete when they exit.
class StdioHandle {
    readonly fd: number;
    blocking = false;

    constructor(fd: number) {
        this.fd = fd;
    }

    setBlocking(blocking: boolean): number {
        this.blocking = !!blocking;
        return 0;
    }
}

export class StdioOutput extends Writable {
    #fd: number;
    #pending: unknown = undefined;
    _handle: StdioHandle;

    constructor(fd: number) {
        super({ decodeStrings: true, autoDestroy: false });
        this.#fd = fd;
        this._handle = new StdioHandle(fd);
        describe(this, fd);
    }

    _write(chunk: Uint8Array, _encoding: string, callback: Function): void {
        let pending: ReturnType<typeof stdioWrite>;
        try {
            pending = stdioWrite(this.#fd, chunk, this._handle.blocking);
        } catch (error) {
            callback(isErrorContext(error) ? uvException(error) : error);
            return;
        }
        if (pending === undefined) {
            callback();
            return;
        }
        const handle = pending[0];
        const promise = pending[1];
        this.#pending = handle;
        PromisePrototypeThen(
            promise,
            (error) => {
                if (this.#pending !== handle) return;
                this.#pending = undefined;
                callback(error === undefined ? undefined : uvException(error));
            },
            (error) => {
                if (this.#pending !== handle) return;
                this.#pending = undefined;
                callback(error);
            },
        );
    }

    // The host owns the descriptor, not this JavaScript stream.
    _destroy(error: unknown, callback: Function): void {
        const pending = this.#pending;
        this.#pending = undefined;
        if (pending !== undefined) stdioCancel(pending);
        callback(error);
    }

    ref(): this {
        return this;
    }

    unref(): this {
        return this;
    }
}

export function createStdio(fd: number): Readable | Writable {
    if (fd === 0) return stdioIsTerminal(fd) ? new (loadTty().ReadStream)(fd) : new Stdin(fd);
    if (fd === 1 || fd === 2)
        return stdioIsTerminal(fd) ? new (loadTty().WriteStream)(fd) : new StdioOutput(fd);
    throw new Error('Invalid standard stream descriptor');
}
