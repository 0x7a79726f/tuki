import { primordials } from 'tuki:core/primordials';
import { Stdin, StdioOutput } from 'tuki:node-stream/stdio';
import { ttyIsatty, ttySize, ttyRawMode, ttyWatchSize, stdioCancel } from 'tuki:node-stream/ops';
import { codedError, invalidArgType, outOfRange, rethrowUvException } from 'tuki:node/errors';
import { env as processEnv } from 'tuki:node/process-core';
import { queueNextTick } from 'tuki:node/ops';
import { getColorDepth, hasColors } from 'tuki:node/tty-color';

const {
    NumberIsInteger,
    NumberIsFinite,
    MathTrunc,
    Error,
    PromisePrototypeThen,
    ObjectDefineProperty,
} = primordials;

export function isatty(fd: unknown): boolean {
    return (
        typeof fd === 'number' &&
        NumberIsInteger(fd) &&
        fd >= 0 &&
        fd <= 0x7fffffff &&
        ttyIsatty(fd)
    );
}

function terminal(fd: unknown): number {
    if (typeof fd !== 'number') throw invalidArgType('fd', 'of type number', fd);
    if (!NumberIsInteger(fd) || fd < 0 || fd > 0x7fffffff) {
        throw outOfRange('fd', '>= 0 and <= 2147483647', fd);
    }
    if (!isatty(fd)) throw codedError(Error, 'ERR_TTY_INIT_FAILED', 'File descriptor is not a TTY');
    return fd;
}

function rawMode(fd: number, enabled: boolean): void {
    try {
        ttyRawMode(fd, enabled);
    } catch (error) {
        rethrowUvException(error);
    }
}

export class ReadStream extends Stdin {
    #terminalFd: number;
    #raw = false;

    constructor(fd: number, options: any = {}) {
        super(terminal(fd), options);
        this.#terminalFd = fd;
        ObjectDefineProperty(this, 'isTTY', { value: true, enumerable: true, configurable: true });
    }

    get isRaw(): boolean {
        return this.#raw;
    }

    setRawMode(mode: boolean): this {
        const enabled = !!mode;
        if (enabled !== this.#raw) {
            rawMode(this.#terminalFd, enabled);
            this.#raw = enabled;
        }
        return this;
    }

    _destroy(error: unknown, callback: Function): void {
        if (this.#raw) {
            try {
                this.setRawMode(false);
            } catch (failure) {
                error ??= failure;
            }
        }
        super._destroy(error, callback);
    }
}

function coordinate(value: unknown, name: string): number {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsFinite(value)) throw outOfRange(name, 'a finite number', value);
    return MathTrunc(value);
}

const CSI = '\x1b[';

export class WriteStream extends StdioOutput {
    #terminalFd: number;
    #columns: number | undefined;
    #rows: number | undefined;
    #watch: unknown = undefined;

    constructor(fd: number) {
        super(terminal(fd));
        this.#terminalFd = fd;
        ObjectDefineProperty(this, 'isTTY', { value: true, enumerable: true, configurable: true });
        this.#refresh();
    }

    #refresh(): void {
        try {
            const size = ttySize(this.#terminalFd);
            this.#columns = size[0];
            this.#rows = size[1];
        } catch {
            this.#columns = undefined;
            this.#rows = undefined;
        }
    }

    get columns(): number | undefined {
        this.#refresh();
        return this.#columns;
    }
    get rows(): number | undefined {
        this.#refresh();
        return this.#rows;
    }

    getWindowSize(): [number | undefined, number | undefined] {
        this.#refresh();
        return [this.#columns, this.#rows];
    }

    getColorDepth(env = processEnv): number {
        return getColorDepth(env);
    }

    hasColors(count?: unknown, env?: Record<string, string | undefined>): boolean {
        return hasColors(count, env);
    }

    clearLine(dir: number, callback?: Function): boolean {
        const direction = coordinate(dir, 'dir');
        return this.write(CSI + (direction < 0 ? '1K' : direction > 0 ? '0K' : '2K'), callback);
    }

    clearScreenDown(callback?: Function): boolean {
        return this.write(CSI + '0J', callback);
    }

    cursorTo(x?: number, y?: number | Function, callback?: Function): boolean {
        if (typeof y === 'function') {
            callback = y;
            y = undefined;
        }
        if (x === undefined) {
            if (callback !== undefined) queueNextTick(callback);
            return true;
        }
        const column = coordinate(x, 'x') + 1;
        return this.write(
            y === undefined
                ? CSI + column + 'G'
                : CSI + (coordinate(y, 'y') + 1) + ';' + column + 'H',
            callback,
        );
    }

    moveCursor(dx: number, dy: number, callback?: Function): boolean {
        dx = coordinate(dx, 'dx');
        dy = coordinate(dy, 'dy');
        let sequence = '';
        if (dx < 0) sequence += CSI + -dx + 'D';
        else if (dx > 0) sequence += CSI + dx + 'C';
        if (dy < 0) sequence += CSI + -dy + 'A';
        else if (dy > 0) sequence += CSI + dy + 'B';
        if (sequence === '') {
            if (callback !== undefined) queueNextTick(callback);
            return true;
        }
        return this.write(sequence, callback);
    }

    #startWatch(): void {
        if (this.#watch !== undefined || this.destroyed || !this.listenerCount('resize')) return;
        if (this.#columns === undefined || this.#rows === undefined) return;
        const watchResult = ttyWatchSize(this.#terminalFd, this.#columns, this.#rows);
        const handle = watchResult[0];
        const promise = watchResult[1];
        this.#watch = handle;
        PromisePrototypeThen(
            promise,
            (size) => {
                if (this.#watch !== handle) return;
                this.#watch = undefined;
                if (size === undefined || this.destroyed) return;
                this.#columns = size[0];
                this.#rows = size[1];
                this.emit('resize');
                this.#startWatch();
            },
            () => {
                if (this.#watch === handle) this.#watch = undefined;
            },
        );
    }

    #stopWatch(): void {
        if (this.#watch === undefined) return;
        const handle = this.#watch;
        this.#watch = undefined;
        stdioCancel(handle);
    }

    on(name, listener): this {
        super.on(name, listener);
        if (name === 'resize') this.#startWatch();
        return this;
    }
    addListener(name, listener): this {
        return this.on(name, listener);
    }
    prependListener(name, listener): this {
        super.prependListener(name, listener);
        if (name === 'resize') this.#startWatch();
        return this;
    }
    removeListener(name, listener): this {
        super.removeListener(name, listener);
        if (!this.listenerCount('resize')) this.#stopWatch();
        return this;
    }
    off(name, listener): this {
        return this.removeListener(name, listener);
    }
    removeAllListeners(name?): this {
        if (arguments.length === 0) super.removeAllListeners();
        else super.removeAllListeners(name);
        if (!this.listenerCount('resize')) this.#stopWatch();
        return this;
    }

    _destroy(error: unknown, callback: Function): void {
        this.#stopWatch();
        super._destroy(error, callback);
    }
}

export default { isatty, ReadStream, WriteStream };
