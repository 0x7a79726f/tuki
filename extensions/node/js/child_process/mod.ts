import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'tuki:node-stream/core';
import { constants } from 'node:os';
import process, { env as processEnv, platform, execPath, execArgv } from 'tuki:node/process-core';
import { bufferFrom, fromBytes, bufferToString, bufferConcat, Buffer } from 'tuki:node/buffer';
import {
    invalidArgType,
    invalidArgValue,
    outOfRange,
    codedError,
    isErrorContext,
    uvException,
} from 'tuki:node/errors';
import { Channel } from 'tuki:node-stream/ipc';
import { ipcListen, ipcClose } from 'tuki:node-stream/ops';
import { commonjsBuiltin, isBuiltinModule } from 'tuki:core/ops';
import { queueNextTick } from 'tuki:node/ops';
import {
    isAbortSignal,
    isAborted,
    abortReason,
    addAbortAlgorithm,
    removeAbortAlgorithm,
} from 'tuki:events/algorithms';
import {
    childSpawn,
    childSpawnSync,
    childRead,
    childWrite,
    childClosePipe,
    childKill,
    childRef,
} from 'tuki:node-stream/ops';

const {
    ArrayIsArray,
    ArrayPrototypePush,
    ArrayPrototypeJoin,
    ObjectKeys,
    ObjectPrototypeHasOwnProperty,
    NumberIsSafeInteger,
    String,
    StringPrototypeIncludes,
    StringPrototypeToUpperCase,
    TypedArrayByteLength,
    Uint8Array,
    PromisePrototypeThen,
    ReflectApply,
    Error,
    TypeError,
    ObjectDefineProperty,
    SymbolFor,
    Promise: PromiseCtor,
    MathMin,
    TypedArraySubarray,
} = primordials;
const Emitter = EventEmitter as any;
const signals = constants.signals;
const windows = platform === 'win32';
const defaultBuffer = 1024 * 1024;
const isEncoding = Buffer.isEncoding;
function normalizeError(error: any) {
    return isErrorContext(error) ? uvException(error) : error;
}

function text(value, name) {
    if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value);
    if (StringPrototypeIncludes(value, '\0'))
        throw invalidArgValue(name, value, 'must not contain null bytes');
    return value;
}
function pathValue(value, name) {
    if (value !== null && typeof value === 'object' && isBuiltinModule('node:url')) {
        const urlModule = commonjsBuiltin('node:url');
        const fileURLToPath = urlModule.fileURLToPath;
        if (typeof fileURLToPath !== 'function') {
            throw new TypeError('node:url does not export fileURLToPath');
        }
        value = fileURLToPath(value);
    }
    return text(value, name);
}
function uint(value, name, max = 0xffffffff) {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsSafeInteger(value) || value < 0 || value > max)
        throw outOfRange(name, '>= 0 and <= ' + max, value);
    return value;
}
function signalNumber(signal: any = 'SIGTERM'): number {
    if (typeof signal === 'string') {
        const name = StringPrototypeToUpperCase(signal);
        if (ObjectPrototypeHasOwnProperty(signals, name)) return signals[name];
    } else if (typeof signal === 'number') {
        if (signal === 0) return 0;
        const names = ObjectKeys(signals);
        for (let i = 0; i < names.length; i++) if (signals[names[i]] === signal) return signal;
    }
    throw codedError(TypeError, 'ERR_UNKNOWN_SIGNAL', 'Unknown signal: ' + signal);
}
function signalName(number: number | undefined): string | null {
    if (number === undefined) return null;
    const names = ObjectKeys(signals);
    for (let i = 0; i < names.length; i++) if (signals[names[i]] === number) return names[i];
    return 'SIG' + number;
}
function stdio(value): string[] {
    if (value === undefined) return ['pipe', 'pipe', 'pipe'];
    const items = typeof value === 'string' ? [value, value, value] : value;
    if (!ArrayIsArray(items) || items.length > 4 || (items.length === 4 && items[3] !== 'ipc'))
        throw invalidArgValue(
            'stdio',
            value,
            'only the three standard streams and optional IPC are supported',
        );
    const result = [];
    for (let i = 0; i < 3; i++) {
        let item = items[i] ?? 'pipe';
        if (item !== null && typeof item === 'object') item = item.fd;
        if (typeof item === 'number') item = 'fd:' + uint(item, 'stdio descriptor', 0x7fffffff);
        if (
            item !== 'pipe' &&
            item !== 'inherit' &&
            item !== 'ignore' &&
            !(typeof item === 'string' && primordials.StringPrototypeStartsWith(item, 'fd:'))
        )
            throw invalidArgValue(
                'stdio',
                item,
                'only pipe, inherit, ignore and file descriptors are supported',
            );
        result[i] = item;
    }
    return result;
}
function optionsFor(file, args, options) {
    file = text(file, 'file');
    if (file.length === 0) throw invalidArgValue('file', file, 'cannot be empty');
    if (!ArrayIsArray(args)) {
        options = args ?? options;
        args = [];
    }
    if (options == null) options = {};
    if (typeof options !== 'object') throw invalidArgType('options', 'of type object', options);
    const argv: string[] = [];
    for (let i = 0; i < args.length; i++) argv[i] = text(String(args[i]), 'args');
    const source = options.env ?? processEnv;
    if (typeof source !== 'object' || source === null)
        throw invalidArgType('env', 'of type object', source);
    const keys = ObjectKeys(source);
    const env: string[] = [];
    for (let i = 0; i < keys.length; i++) {
        const key = text(keys[i], 'env key');
        const upper = StringPrototypeToUpperCase(key);
        if (
            upper === 'TUKI_IPC_PORT' ||
            upper === 'TUKI_IPC_TOKEN' ||
            upper === 'TUKI_IPC_SERIALIZATION'
        )
            continue;
        if (StringPrototypeIncludes(key, '='))
            throw invalidArgValue('env key', key, 'must not contain =');
        if (source[key] !== undefined) {
            ArrayPrototypePush(env, key);
            ArrayPrototypePush(env, text(String(source[key]), 'env value'));
        }
    }
    const cwd = options.cwd === undefined ? undefined : pathValue(options.cwd, 'cwd');
    const argv0 = options.argv0 === undefined ? undefined : text(options.argv0, 'argv0');
    let verbatim = !!options.windowsVerbatimArguments;
    let shellFile = file;
    let shellArgs = argv;
    if (options.shell) {
        shellFile =
            typeof options.shell === 'string'
                ? text(options.shell, 'shell')
                : windows
                  ? (source.ComSpec ?? source.COMSPEC ?? 'cmd.exe')
                  : '/bin/sh';
        const line = file + (argv.length ? ' ' + ArrayPrototypeJoin(argv, ' ') : '');
        const shellName = primordials.StringPrototypeToLowerCase(shellFile);
        const cmdShell =
            windows &&
            (shellName === 'cmd' ||
                shellName === 'cmd.exe' ||
                primordials.StringPrototypeEndsWith(shellName, '\\cmd.exe') ||
                primordials.StringPrototypeEndsWith(shellName, '/cmd.exe'));
        shellArgs = cmdShell ? ['/d', '/s', '/c', '"' + line + '"'] : ['-c', line];
        if (cmdShell) verbatim = true;
    }
    const modes = stdio(options.stdio);
    const ipc = ArrayIsArray(options.stdio) && options.stdio[3] === 'ipc';
    if (
        ipc &&
        options.serialization !== undefined &&
        options.serialization !== 'json' &&
        options.serialization !== 'advanced'
    )
        throw invalidArgValue('serialization', options.serialization, 'must be json or advanced');
    const timeout = uint(options.timeout ?? 0, 'timeout');
    const killSignal = signalNumber(options.killSignal);
    if (killSignal === 0)
        throw invalidArgValue('killSignal', 0, 'must terminate or signal a child');
    if (options.signal !== undefined && !isAbortSignal(options.signal))
        throw invalidArgType('signal', 'an AbortSignal', options.signal);
    return {
        file: shellFile,
        args: shellArgs,
        cwd,
        env,
        modes,
        ipc,
        timeout,
        killSignal,
        options,
        argv0,
        verbatim,
        detached: !!options.detached,
        hide: !!options.windowsHide,
        uid: options.uid === undefined ? undefined : uint(options.uid, 'uid'),
        gid: options.gid === undefined ? undefined : uint(options.gid, 'gid'),
    };
}

class Output extends Readable {
    #handle: unknown;
    #fd: number;
    constructor(handle, fd) {
        super();
        this.#handle = handle;
        this.#fd = fd;
    }
    _read(size) {
        PromisePrototypeThen(
            childRead(this.#handle, this.#fd, size),
            (bytes) => {
                if (!this.destroyed) this.push(TypedArrayByteLength(bytes) === 0 ? null : bytes);
            },
            (error) => {
                if (!this.destroyed) this.destroy(error);
            },
        );
    }
    _destroy(error, callback) {
        childClosePipe(this.#handle, this.#fd);
        callback(error);
    }
}
class Input extends Writable {
    #handle: unknown;
    constructor(handle) {
        super();
        this.#handle = handle;
    }
    _write(chunk, _encoding, callback) {
        PromisePrototypeThen(childWrite(this.#handle, chunk), () => callback(), callback);
    }
    _final(callback) {
        childClosePipe(this.#handle, 0);
        callback();
    }
    _destroy(error, callback) {
        childClosePipe(this.#handle, 0);
        callback(error);
    }
}

export class ChildProcess extends Emitter {
    pid: number | undefined;
    exitCode: number | null = null;
    signalCode: string | null = null;
    killed = false;
    #ipc: Channel | undefined;
    get connected(): boolean {
        return this.#ipc?.connected ?? false;
    }
    get channel(): Channel | null {
        return this.#ipc?.connected ? this.#ipc : null;
    }
    stdin: Writable | null = null;
    stdout: Readable | null = null;
    stderr: Readable | null = null;
    stdio: any[] = [null, null, null];
    spawnfile = '';
    spawnargs: string[] = [];
    #handle: unknown = undefined;
    #started = false;
    #exited = false;
    #closed = false;
    #pipes = 0;

    constructor() {
        super();
    }

    spawn(file, args?, options?): this {
        const config = optionsFor(file, args, options);
        return this._start(config);
    }

    _start(config): this {
        if (this.#started) throw new Error('ChildProcess already started');
        this.#started = true;
        this.spawnfile = config.file;
        this.spawnargs = [config.file];
        for (let i = 0; i < config.args.length; i++) this.spawnargs[i + 1] = config.args[i];
        let wait;
        let ipcHandle;
        try {
            if (config.ipc) {
                const listener = ipcListen();
                const handle = listener[0];
                const port = listener[1];
                const token = listener[2];
                ipcHandle = handle;
                ArrayPrototypePush(
                    config.env,
                    'TUKI_IPC_PORT',
                    port,
                    'TUKI_IPC_TOKEN',
                    token,
                    'TUKI_IPC_SERIALIZATION',
                    config.options.serialization ?? 'json',
                );
            }
            const result = childSpawn(config);
            this.#handle = result[0];
            this.pid = result[1];
            wait = result[2];
        } catch (error) {
            if (ipcHandle !== undefined) ipcClose(ipcHandle);
            const failure = normalizeError(error);
            failure.path = config.file;
            failure.spawnargs = config.args;
            queueNextTick(() => {
                this.#exited = true;
                this.emit('error', failure);
                this.#finish();
            });
            return this;
        }
        if (config.modes[0] === 'pipe') this.stdin = new Input(this.#handle);
        if (config.modes[1] === 'pipe') this.stdout = new Output(this.#handle, 1);
        if (config.modes[2] === 'pipe') this.stderr = new Output(this.#handle, 2);
        this.stdio = [this.stdin, this.stdout, this.stderr];
        for (let i = 0; i < 3; i++) {
            const pipe = this.stdio[i];
            if (pipe === null) continue;
            this.#pipes++;
            pipe.once('close', () => {
                this.#pipes--;
                this.#finish();
            });
        }
        if (ipcHandle !== undefined) {
            this.stdio[3] = null;
            this.#pipes++;
            this.#ipc = new Channel(
                ipcHandle,
                this,
                () => {
                    this.#pipes--;
                    this.#finish();
                },
                undefined,
                config.options.serialization === 'advanced',
            );
            this.#ipc.start();
        }
        queueNextTick(() => this.emit('spawn'));
        const signal = config.options.signal;
        const abort = () => {
            if (this.#exited) return;
            this.kill(config.killSignal);
            const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted');
            error.name = 'AbortError';
            error.cause = abortReason(signal);
            this.emit('error', error);
        };
        if (signal !== undefined) {
            addAbortAlgorithm(signal, abort);
            if (isAborted(signal)) queueNextTick(abort);
        }
        const complete = (status, failure?) => {
            if (signal !== undefined) removeAbortAlgorithm(signal, abort);
            this.#exited = true;
            this.exitCode = status?.[0] ?? null;
            this.signalCode = signalName(status?.[1]);
            if (status?.[2]) this.killed = true;
            if (this.stdin !== null && !this.stdin.destroyed) this.stdin.destroy();
            if (failure) this.emit('error', normalizeError(failure));
            else this.emit('exit', this.exitCode, this.signalCode);
            // After exit, drain unconsumed output so close can be emitted.
            if (this.stdout !== null && !this.stdout.destroyed) this.stdout.resume();
            if (this.stderr !== null && !this.stderr.destroyed) this.stderr.resume();
            this.#finish();
        };
        PromisePrototypeThen(
            wait,
            (status) => complete(status),
            (error) => complete(undefined, error),
        );
        return this;
    }

    #finish() {
        if (this.#closed || !this.#exited || this.#pipes !== 0) return;
        this.#closed = true;
        this.emit('close', this.exitCode, this.signalCode);
    }

    kill(signal?: string | number): boolean {
        const number = signalNumber(signal);
        if (this.#handle === undefined || this.#exited) return false;
        try {
            const result = childKill(this.#handle, number);
            if (result && number !== 0) this.killed = true;
            return result;
        } catch (error) {
            this.emit('error', normalizeError(error));
            return false;
        }
    }
    send(message, sendHandle?, options?, callback?): boolean {
        if (this.#ipc !== undefined) return this.#ipc.send(message, sendHandle, options, callback);
        const error = codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed');
        const cb =
            typeof sendHandle === 'function'
                ? sendHandle
                : typeof options === 'function'
                  ? options
                  : callback;
        queueNextTick(() => (typeof cb === 'function' ? cb(error) : this.emit('error', error)));
        return false;
    }
    disconnect(): void {
        if (this.#ipc !== undefined) this.#ipc.disconnect();
        else
            queueNextTick(() =>
                this.emit('error', codedError(Error, 'ERR_IPC_DISCONNECTED', 'No IPC channel')),
            );
    }
    ref(): void {
        this.#ipc?.ref();
        if (this.#handle !== undefined) childRef(this.#handle, true);
    }
    unref(): void {
        this.#ipc?.unref();
        if (this.#handle !== undefined) childRef(this.#handle, false);
    }
}

export function spawn(file, args?, options?) {
    return new ChildProcess().spawn(file, args, options);
}
export function fork(modulePath, args?, options?) {
    if (!ArrayIsArray(args)) {
        options = args ?? options;
        args = [];
    }
    options ??= {};
    if (typeof options !== 'object') throw invalidArgType('options', 'of type object', options);
    const file = pathValue(modulePath, 'modulePath');
    const executable = text(options.execPath ?? execPath, 'execPath');
    const runtimeArgs = options.execArgv ?? execArgv;
    if (!ArrayIsArray(runtimeArgs)) throw invalidArgType('execArgv', 'an Array', runtimeArgs);
    const argv = [];
    for (let i = 0; i < runtimeArgs.length; i++) {
        const value = text(runtimeArgs[i], 'execArgv');
        // Evaluation/printing options do not belong to a forked file entrypoint.
        if (options.execArgv === undefined && (value === '--eval' || value === '--print')) {
            i++;
            continue;
        }
        ArrayPrototypePush(argv, value);
    }
    ArrayPrototypePush(argv, '--', file);
    for (let i = 0; i < args.length; i++) ArrayPrototypePush(argv, text(String(args[i]), 'args'));
    let modes = options.stdio;
    if (modes === undefined)
        modes = options.silent
            ? ['pipe', 'pipe', 'pipe', 'ipc']
            : ['inherit', 'inherit', 'inherit', 'ipc'];
    else if (typeof modes === 'string') modes = [modes, modes, modes, 'ipc'];
    else if (!ArrayIsArray(modes) || modes.length !== 4 || modes[3] !== 'ipc')
        throw invalidArgValue('stdio', modes, 'fork requires an IPC channel at index 3');
    return spawn(executable, argv, { ...options, stdio: modes, shell: false });
}

function decode(bytes, encoding) {
    if (bytes === undefined) return null;
    const buffer = fromBytes(bytes);
    return encoding === undefined || encoding === null || encoding === 'buffer'
        ? buffer
        : ReflectApply(bufferToString, buffer, [encoding]);
}
export function spawnSync(file, args?, options?) {
    const config = optionsFor(file, args, options);
    const o = config.options;
    if (config.ipc) throw invalidArgValue('stdio', o.stdio, 'IPC is asynchronous only');
    const input =
        o.input === undefined
            ? new Uint8Array(0)
            : bufferFrom(o.input, o.encoding === 'buffer' ? undefined : o.encoding);
    const max = bufferLimit(o.maxBuffer);
    if (o.encoding != null && o.encoding !== 'buffer' && !isEncoding(o.encoding))
        throw invalidArgValue('encoding', o.encoding, 'is invalid');
    try {
        const result = childSpawnSync(config, input, max);
        const stdout = decode(result[3], o.encoding),
            stderr = decode(result[4], o.encoding);
        const value: any = {
            pid: result[0],
            status: result[1] ?? null,
            signal: signalName(result[2]),
            output: [null, stdout, stderr],
            stdout,
            stderr,
        };
        if (result[5] !== undefined)
            value.error = codedError(
                Error,
                result[5],
                'spawnSync ' + config.file + ' ' + result[5],
            );
        return value;
    } catch (error) {
        return {
            pid: 0,
            status: null,
            signal: null,
            output: null,
            stdout: null,
            stderr: null,
            error: normalizeError(error),
        };
    }
}

// Buffered convenience functions deliberately share the same spawn and stream machinery.
function execArguments(args, options, callback) {
    if (typeof args === 'function') {
        callback = args;
        args = [];
        options = {};
    } else if (!ArrayIsArray(args)) {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        } else if (typeof args !== 'object' && args !== undefined && args !== null)
            throw invalidArgType('args', 'an Array', args);
        options = args ?? options;
        args = [];
    } else if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    if (options == null) options = {};
    if (typeof options !== 'object') throw invalidArgType('options', 'of type object', options);
    if (callback !== undefined && callback !== null && typeof callback !== 'function')
        throw invalidArgType('callback', 'of type function', callback);
    return { args, options, callback };
}

function executionError(command, code, signal, stderr, killed) {
    const error: any = new Error('Command failed: ' + command + '\n' + stderr);
    error.code = code;
    error.signal = signal;
    error.killed = killed;
    error.cmd = command;
    return error;
}

function encoded(buffer, encoding) {
    return encoding === 'buffer' || encoding === null
        ? buffer
        : ReflectApply(bufferToString, buffer, [encoding]);
}

function bufferLimit(value) {
    if (value === Infinity) return 0xffffffff;
    return uint(value ?? defaultBuffer, 'maxBuffer');
}

export function execFile(file, args?, options?, callback?) {
    const parsed = execArguments(args, options, callback);
    const o = parsed.options;
    const limit = bufferLimit(o.maxBuffer);
    const encoding = o.encoding === undefined ? 'utf8' : o.encoding;
    if (encoding !== null && encoding !== 'buffer' && !isEncoding(encoding))
        throw invalidArgValue('encoding', encoding, 'is invalid');
    const child = spawn(file, parsed.args, { ...o, stdio: 'pipe' });
    const parts = [[], []];
    const sizes = [0, 0];
    let failure: any;
    let completed = false;
    let command = file;
    for (let i = 0; i < parsed.args.length; i++) command += ' ' + String(parsed.args[i]);

    function collect(index, chunk) {
        if (completed) return;
        const n = TypedArrayByteLength(chunk);
        const room = MathMin(n, MathMin(limit - sizes[index], 0xffffffff));
        if (room > 0) {
            ArrayPrototypePush(
                parts[index],
                room === n ? chunk : fromBytes(TypedArraySubarray(chunk, 0, room)),
            );
            sizes[index] += room;
        }
        if (n > room && failure === undefined) {
            failure = codedError(
                primordials.RangeError,
                'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
                (index === 0 ? 'stdout' : 'stderr') + ' maxBuffer length exceeded',
            );
            child.kill(o.killSignal);
            child.stdout?.destroy();
            child.stderr?.destroy();
        }
    }

    const pipeError = (error) => {
        failure ??= error;
        child.kill(o.killSignal);
    };
    child.stdin?.on('error', pipeError);
    child.stdout?.on('error', pipeError);
    child.stderr?.on('error', pipeError);
    child.stdout?.on('data', (chunk) => collect(0, chunk));
    child.stderr?.on('data', (chunk) => collect(1, chunk));
    child.on('error', (error) => {
        failure ??= error;
    });
    child.once('close', (code, signal) => {
        if (completed) return;
        completed = true;
        const stdout = encoded(bufferConcat(parts[0], sizes[0]), encoding);
        const stderr = encoded(bufferConcat(parts[1], sizes[1]), encoding);
        let error = failure;
        if (error === undefined && (code !== 0 || signal !== null || child.killed))
            error = executionError(command, code, signal, stderr, child.killed);
        if (error !== undefined) {
            error.cmd = command;
            error.killed ??= child.killed;
            error.signal ??= signal;
        }
        if (typeof parsed.callback === 'function') parsed.callback(error ?? null, stdout, stderr);
    });
    return child;
}

export function exec(command, options?, callback?) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    if (options != null && typeof options !== 'object')
        throw invalidArgType('options', 'of type object', options);
    return execFile(
        command,
        [],
        { ...options, shell: typeof options?.shell === 'string' ? options.shell : true },
        callback,
    );
}

export function execFileSync(file, args?, options?) {
    const parsed = execArguments(args, options, undefined);
    const result = spawnSync(file, parsed.args, parsed.options);
    if (parsed.options.stdio === undefined && result.stderr !== null)
        process.stderr.write(result.stderr);
    if (result.error !== undefined || result.status !== 0 || result.signal !== null) {
        const error =
            result.error ??
            executionError(file, result.status, result.signal, result.stderr ?? '', false);
        error.status = result.status;
        error.signal = result.signal;
        error.output = result.output;
        error.pid = result.pid;
        error.stdout = result.stdout;
        error.stderr = result.stderr;
        throw error;
    }
    return result.stdout;
}

export function execSync(command, options?) {
    if (options != null && typeof options !== 'object')
        throw invalidArgType('options', 'of type object', options);
    return execFileSync(command, [], {
        ...options,
        shell: typeof options?.shell === 'string' ? options.shell : true,
    });
}

const customPromisify = SymbolFor('nodejs.util.promisify.custom');
function promisified(fn) {
    return function (...args: any[]) {
        let resolve, reject;
        const promise = new PromiseCtor((yes, no) => {
            resolve = yes;
            reject = no;
        });
        try {
            ArrayPrototypePush(args, (error, stdout, stderr) => {
                if (error !== null && error !== undefined) {
                    error.stdout = stdout;
                    error.stderr = stderr;
                    reject(error);
                } else resolve({ stdout, stderr });
            });
            const child = ReflectApply(fn, undefined, args);
            ObjectDefineProperty(promise, 'child', {
                value: child,
                enumerable: true,
                configurable: true,
            });
        } catch (error) {
            reject(error);
        }
        return promise;
    };
}
ObjectDefineProperty(exec, customPromisify, { value: promisified(exec), configurable: true });
ObjectDefineProperty(execFile, customPromisify, {
    value: promisified(execFile),
    configurable: true,
});

export default { ChildProcess, spawn, spawnSync, exec, execSync, execFile, execFileSync, fork };
