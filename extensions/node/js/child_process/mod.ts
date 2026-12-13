import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'tuki:node-stream/core';
import { constants } from 'node:os';
import { env as processEnv, platform } from 'tuki:node/process-core';
import { bufferFrom, fromBytes, bufferToString } from 'tuki:node/buffer';
import { invalidArgType, invalidArgValue, outOfRange, codedError, isErrorContext, uvException } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { isAbortSignal, isAborted, abortReason, addAbortAlgorithm, removeAbortAlgorithm } from 'tuki:events/algorithms';
import { childSpawn, childSpawnSync, childRead, childWrite, childClosePipe, childKill, childRef } from 'tuki:node-stream/ops';

const { ArrayIsArray, ArrayPrototypePush, ArrayPrototypeJoin, ObjectKeys, ObjectCreate,
    ObjectPrototypeHasOwnProperty, NumberIsSafeInteger, String, StringPrototypeIncludes,
    StringPrototypeToUpperCase, TypedArrayByteLength, Uint8Array, PromisePrototypeThen,
    ReflectApply, Error, TypeError } = primordials;
const Emitter = EventEmitter as any;
const signals = constants.signals;
const windows = platform === 'win32';
const defaultBuffer = 1024 * 1024;
function noop() {}
function normalizeError(error: any) { return isErrorContext(error) ? uvException(error) : error; }

function text(value, name) {
    if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value);
    if (StringPrototypeIncludes(value, '\0')) throw invalidArgValue(name, value, 'must not contain null bytes');
    return value;
}
function uint(value, name, max = 0xffffffff) {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsSafeInteger(value) || value < 0 || value > max) throw outOfRange(name, '>= 0 and <= ' + max, value);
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
    if (!ArrayIsArray(items) || items.length > 3) throw invalidArgValue('stdio', value, 'only the three standard streams are supported');
    const result = [];
    for (let i = 0; i < 3; i++) {
        let item = items[i] ?? 'pipe';
        if (item === i) item = 'inherit';
        if (item !== 'pipe' && item !== 'inherit' && item !== 'ignore')
            throw invalidArgValue('stdio', item, 'only pipe, inherit, ignore and matching standard descriptors are supported');
        result[i] = item;
    }
    return result;
}
function optionsFor(file, args, options) {
    file = text(file, 'file');
    if (file.length === 0) throw invalidArgValue('file', file, 'cannot be empty');
    if (!ArrayIsArray(args)) { options = args ?? options; args = []; }
    if (options == null) options = {};
    if (typeof options !== 'object') throw invalidArgType('options', 'of type object', options);
    const argv: string[] = [];
    for (let i = 0; i < args.length; i++) argv[i] = text(String(args[i]), 'args');
    const source = options.env ?? processEnv;
    if (typeof source !== 'object' || source === null) throw invalidArgType('env', 'of type object', source);
    const keys = ObjectKeys(source);
    const env: string[] = [];
    for (let i = 0; i < keys.length; i++) {
        const key = text(keys[i], 'env key');
        if (StringPrototypeIncludes(key, '=')) throw invalidArgValue('env key', key, 'must not contain =');
        if (source[key] !== undefined) { ArrayPrototypePush(env, key); ArrayPrototypePush(env, text(String(source[key]), 'env value')); }
    }
    const cwd = options.cwd === undefined ? undefined : text(options.cwd, 'cwd');
    let shellFile = file;
    let shellArgs = argv;
    if (options.shell) {
        shellFile = typeof options.shell === 'string' ? text(options.shell, 'shell') :
            windows ? (source.ComSpec ?? source.COMSPEC ?? 'cmd.exe') : '/bin/sh';
        const line = file + (argv.length ? ' ' + ArrayPrototypeJoin(argv, ' ') : '');
        shellArgs = windows ? ['/d', '/s', '/c', line] : ['-c', line];
    }
    const modes = stdio(options.stdio);
    const timeout = uint(options.timeout ?? 0, 'timeout');
    const killSignal = signalNumber(options.killSignal);
    if (killSignal === 0) throw invalidArgValue('killSignal', 0, 'must terminate or signal a child');
    if (options.signal !== undefined && !isAbortSignal(options.signal))
        throw invalidArgType('signal', 'an AbortSignal', options.signal);
    return { file: shellFile, args: shellArgs, cwd, env, modes, timeout, killSignal, options,
        detached: !!options.detached, hide: !!options.windowsHide,
        uid: options.uid === undefined ? undefined : uint(options.uid, 'uid'),
        gid: options.gid === undefined ? undefined : uint(options.gid, 'gid') };
}

class Output extends Readable {
    #handle: unknown;
    #fd: number;
    constructor(handle, fd) { super(); this.#handle = handle; this.#fd = fd; }
    _read(size) {
        PromisePrototypeThen(childRead(this.#handle, this.#fd, size), bytes => {
            if (!this.destroyed) this.push(TypedArrayByteLength(bytes) === 0 ? null : bytes);
        }, error => { if (!this.destroyed) this.destroy(error); });
    }
    _destroy(error, callback) { childClosePipe(this.#handle, this.#fd); callback(error); }
}
class Input extends Writable {
    #handle: unknown;
    constructor(handle) { super(); this.#handle = handle; }
    _write(chunk, _encoding, callback) {
        PromisePrototypeThen(childWrite(this.#handle, chunk), () => callback(), callback);
    }
    _final(callback) { childClosePipe(this.#handle, 0); callback(); }
    _destroy(error, callback) { childClosePipe(this.#handle, 0); callback(error); }
}

export class ChildProcess extends Emitter {
    pid: number | undefined;
    exitCode: number | null = null;
    signalCode: string | null = null;
    killed = false;
    connected = false;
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

    constructor() { super(); }

    spawn(file, args?, options?): this {
        const config = optionsFor(file, args, options);
        return this._start(config);
    }

    _start(config): this {
        if (this.#started) throw new Error('ChildProcess already started');
        this.#started = true;
        this.spawnfile = config.file;
        this.spawnargs = [config.file, ...config.args];
        let wait;
        try {
            const result = childSpawn(config.file, config.args, config.cwd, config.env, config.modes,
                config.detached, config.hide, config.uid, config.gid, config.timeout, config.killSignal);
            this.#handle = result[0]; this.pid = result[1]; wait = result[2];
        } catch (error) {
            const failure = normalizeError(error);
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
        for (let i = 1; i < 3; i++) {
            const pipe = this.stdio[i];
            if (pipe === null) continue;
            this.#pipes++;
            pipe.once('close', () => { this.#pipes--; this.#finish(); });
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
            if (this.stdin !== null && !this.stdin.destroyed) this.stdin.destroy();
            if (failure) this.emit('error', normalizeError(failure));
            else this.emit('exit', this.exitCode, this.signalCode);
            // After exit, drain unconsumed output so close can be emitted.
            if (this.stdout !== null && !this.stdout.destroyed) this.stdout.resume();
            if (this.stderr !== null && !this.stderr.destroyed) this.stderr.resume();
            this.#finish();
        };
        PromisePrototypeThen(wait, status => complete(status), error => complete(undefined, error));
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
        const result = childKill(this.#handle, number);
        if (result && number !== 0) this.killed = true;
        return result;
    }
    ref(): void { if (this.#handle !== undefined) childRef(this.#handle, true); }
    unref(): void { if (this.#handle !== undefined) childRef(this.#handle, false); }
}

export function spawn(file, args?, options?) { return new ChildProcess().spawn(file, args, options); }
function decode(bytes, encoding) {
    if (bytes === undefined) return null;
    const buffer = fromBytes(bytes);
    return encoding === undefined || encoding === null || encoding === 'buffer' ? buffer :
        ReflectApply(bufferToString, buffer, [encoding]);
}
export function spawnSync(file, args?, options?) {
    const config = optionsFor(file, args, options);
    const o = config.options;
    const input = o.input === undefined ? new Uint8Array(0) : bufferFrom(o.input, o.encoding === 'buffer' ? undefined : o.encoding);
    const max = uint(o.maxBuffer ?? defaultBuffer, 'maxBuffer');
    try {
        const result = childSpawnSync(config.file, config.args, config.cwd, config.env, config.modes,
            config.detached, config.hide, config.uid, config.gid, config.timeout, config.killSignal, input, max);
        const stdout = decode(result[3], o.encoding), stderr = decode(result[4], o.encoding);
        const value: any = { pid: result[0], status: result[1] ?? null, signal: signalName(result[2]),
            output: [null, stdout, stderr], stdout, stderr };
        if (result[5] !== undefined) value.error = codedError(Error, result[5], 'spawnSync ' + config.file + ' ' + result[5]);
        return value;
    } catch (error) {
        return { pid: 0, status: null, signal: null, output: null, stdout: null, stderr: null, error: normalizeError(error) };
    }
}

export default { ChildProcess, spawn, spawnSync };
