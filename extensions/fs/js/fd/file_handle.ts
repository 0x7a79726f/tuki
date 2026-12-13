import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { ReadStream, WriteStream } from 'tuki:fs/file_streams';
import * as fd from 'tuki:fs/fd_api';
import * as path from 'tuki:fs/path_api';
import { bufferFrom } from 'tuki:node/buffer';
import { codedError } from 'tuki:node/errors';

const { PromiseResolve, PromisePrototypeThen, Uint8Array, ArrayBufferIsView, Error } = primordials;
const Emitter = EventEmitter as any;
const noop = () => {};

export class FileHandle extends Emitter {
    #fd: number;
    #tail: Promise<unknown> = PromiseResolve(undefined);
    #closing: Promise<void> | undefined;

    constructor(descriptor: number) {
        super();
        this.#fd = descriptor;
    }

    get fd(): number {
        return this.#fd;
    }

    #run(operation: (descriptor: number) => any): Promise<any> {
        if (this.#closing !== undefined || this.#fd < 0) {
            return primordials.PromiseReject(codedError(Error, 'EBADF', 'file closed'));
        }
        const descriptor = this.#fd;
        const result = PromisePrototypeThen(this.#tail, () => operation(descriptor));
        this.#tail = PromisePrototypeThen(result, noop, noop);
        return result;
    }

    close(): Promise<void> {
        if (this.#closing !== undefined) return this.#closing;
        const descriptor = this.#fd;
        this.#closing = PromisePrototypeThen(this.#tail, async () => {
            try {
                await fd.closeAsync(descriptor);
            } finally {
                this.#fd = -1;
                this.emit('close');
            }
        });
        return this.#closing;
    }

    async read(buffer?: any, offset?: any, length?: number, position?: number) {
        if (
            buffer === undefined ||
            (buffer !== null && typeof buffer === 'object' && !ArrayBufferIsView(buffer))
        ) {
            const options = buffer ?? {};
            buffer = options.buffer ?? bufferFrom(new Uint8Array(16384));
            offset = options;
        }
        const bytesRead = await this.#run((id) =>
            fd.readAsync(id, buffer, offset, length, position),
        );
        return { bytesRead, buffer };
    }

    async write(buffer: any, offset?: any, length?: any, position?: number) {
        const bytesWritten = await this.#run((id) =>
            fd.writeAsync(id, buffer, offset, length, position),
        );
        return { bytesWritten, buffer };
    }

    async readv(buffers: any[], position?: number) {
        const bytesRead = await this.#run((id) => fd.readvAsync(id, buffers, position));
        return { bytesRead, buffers };
    }

    async writev(buffers: any[], position?: number) {
        const bytesWritten = await this.#run((id) => fd.writevAsync(id, buffers, position));
        return { bytesWritten, buffers };
    }

    createReadStream(options?: any) {
        return new ReadStream(undefined, { ...options, fd: this });
    }
    createWriteStream(options?: any) {
        return new WriteStream(undefined, { ...options, fd: this });
    }

    readFile(options?: any) {
        return this.#run((id) => path.readFileAsync(id, options));
    }
    writeFile(data: any, options?: any) {
        return this.#run((id) => path.writeFileAsync(id, data, options));
    }
    appendFile(data: any, options?: any) {
        return this.#run((id) => path.appendFileAsync(id, data, options));
    }
    stat(options?: any) {
        return this.#run((id) => fd.fstatAsync(id, options));
    }
    sync() {
        return this.#run((id) => fd.fsyncAsync(id));
    }
    datasync() {
        return this.#run((id) => fd.fdatasyncAsync(id));
    }
    truncate(len = 0) {
        return this.#run((id) => fd.ftruncateAsync(id, len));
    }
    chmod(mode: number | string) {
        return this.#run((id) => fd.fchmodAsync(id, mode));
    }
    chown(uid: number, gid: number) {
        return this.#run((id) => fd.fchownAsync(id, uid, gid));
    }
    utimes(atime: any, mtime: any) {
        return this.#run((id) => fd.futimesAsync(id, atime, mtime));
    }
}

if (primordials.Symbol.asyncDispose !== undefined) {
    primordials.ObjectDefineProperty(FileHandle.prototype, primordials.Symbol.asyncDispose, {
        value: FileHandle.prototype.close,
        configurable: true,
        writable: true,
    });
}
