import { primordials } from 'tuki:core/primordials';
import { Readable, Writable } from 'tuki:node-stream/core';
import {
    stdioIsTerminal,
    stdioWrite,
    stdioRead,
    stdioReadRef,
    stdioReadCancel,
} from 'tuki:node-stream/ops';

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

class Stdin extends Readable {
    #pending: unknown = undefined;
    #referenced = true;
    #paused = false;

    constructor() {
        super({ highWaterMark: 64 * 1024 });
        describe(this, 0);
    }

    _read(size: number): void {
        if (this.#pending !== undefined) return;
        const [handle, promise] = stdioRead(size, this.#referenced && !this.#paused);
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
            stdioReadRef(this.#pending, this.#referenced && !this.#paused);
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
        if (pending !== undefined) stdioReadCancel(pending);
        callback(error);
    }
}

class StdioOutput extends Writable {
    #fd: number;

    constructor(fd: number) {
        super({ decodeStrings: true, autoDestroy: false });
        this.#fd = fd;
        describe(this, fd);
    }

    _write(chunk: Uint8Array, _encoding: string, callback: Function): void {
        try {
            stdioWrite(this.#fd, chunk);
        } catch (error) {
            callback(error);
            return;
        }
        callback();
    }

    // The host owns the descriptor, not this JavaScript stream.
    _destroy(error: unknown, callback: Function): void {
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
    if (fd === 0) return new Stdin();
    if (fd === 1 || fd === 2) return new StdioOutput(fd);
    throw new Error('Invalid standard stream descriptor');
}
