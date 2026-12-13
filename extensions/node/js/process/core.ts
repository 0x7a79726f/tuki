import {
    processConfig,
    parseEnvEntries,
    readEnvFile,
    processCwd,
    processExit,
    processHrtime,
    processMemoryUsage,
    processRss,
    processSetExitCode,
    processUptime,
    queueNextTick,
} from 'tuki:node/ops';
import { EventEmitter } from 'node:events';
import { getStdio } from 'tuki:node/stdio-config';
import { commonjsBuiltin, isBuiltinModule } from 'tuki:core/ops';
import { rethrowUvException } from 'tuki:node/errors';
import { primordials } from 'tuki:core/primordials';

const {
    BigInt,
    Number,
    Proxy,
    RangeError,
    String,
    TypeError,
    ArrayIsArray,
    JSONStringify,
    MapPrototypeDelete,
    MapPrototypeGet,
    MapPrototypeSet,
    NumberIsInteger,
    NumberIsNaN,
    NumberIsSafeInteger,
    ObjectDefineProperty,
    ObjectPrototypeHasOwnProperty,
    ReflectDefineProperty,
    ReflectDeleteProperty,
    ReflectGet,
    ReflectGetOwnPropertyDescriptor,
    ReflectHas,
    StringPrototypeToUpperCase,
    StringPrototypeStartsWith,
    SymbolToStringTag,
} = primordials;

const config = processConfig();
const windows = config.platform === 'win32';

function codedError(Constructor, code: string, message: string) {
    const error = new Constructor(message);

    error.code = code;

    return error;
}

function describe(value: unknown): string {
    if (value === null || value === undefined) {
        return `Received ${value}`;
    }

    if (typeof value === 'function') {
        return `Received function ${value.name || '<anonymous>'}`;
    }

    if (typeof value === 'object') {
        return 'Received an instance of Object';
    }

    if (typeof value === 'string') {
        return `Received type string (${JSONStringify(value)})`;
    }

    return `Received type ${typeof value} (${String(value)})`;
}

function invalidType(name: string, expected: string, value: unknown) {
    return codedError(
        TypeError,
        'ERR_INVALID_ARG_TYPE',
        `The "${name}" argument must be ${expected}. ${describe(value)}`,
    );
}

function outOfRange(name: string, range: string, received: unknown) {
    return codedError(
        RangeError,
        'ERR_OUT_OF_RANGE',
        `The value of "${name}" is out of range. It must be ${range}. Received ${received}`,
    );
}

// Node accepts integers and strings that contain an integer.
function exitCodeValue(code: unknown): number | undefined {
    if (code === undefined || code === null) {
        return undefined;
    }

    let numeric = code;

    if (typeof code === 'string' && code !== '' && !NumberIsNaN(Number(code))) {
        numeric = Number(code);
    }

    if (typeof numeric !== 'number') {
        throw invalidType('code', 'of type number', code);
    }

    if (!NumberIsInteger(numeric)) {
        throw outOfRange('code', 'an integer', numeric);
    }

    if (!NumberIsSafeInteger(numeric)) {
        throw outOfRange('code', '>= -9007199254740991 && <= 9007199254740991', numeric);
    }

    // Node stores exit codes in an Int32Array.
    return numeric | 0;
}

let currentExitCode: number | undefined = undefined;

function setExitCode(code: unknown): void {
    const value = exitCodeValue(code);

    processSetExitCode(value);
    currentExitCode = value;
}

function invalidEnvDescriptor(message: string) {
    return codedError(TypeError, 'ERR_INVALID_OBJECT_DEFINE_PROPERTY', `'process.env' ${message}`);
}

function createEnv(entries: [string, string][]) {
    const target: Record<string, string> = {};
    // Windows environment names are case-insensitive. Keep the original spelling of
    // the first definition, as Windows does.
    const names = windows ? new primordials.Map() : undefined;

    function key(property: string | symbol): string | symbol {
        if (names === undefined || typeof property !== 'string') {
            return property;
        }

        return MapPrototypeGet(names, StringPrototypeToUpperCase(property)) ?? property;
    }

    function define(property: string | symbol, value: string): boolean {
        const name = key(property);

        if (names !== undefined && typeof name === 'string') {
            MapPrototypeSet(names, StringPrototypeToUpperCase(name), name);
        }

        return ReflectDefineProperty(target, name, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        });
    }

    for (let index = 0; index < entries.length; index++) {
        define(entries[index][0], entries[index][1]);
    }

    return new Proxy(target, {
        get(target, property) {
            if (typeof property === 'symbol') {
                return ReflectGet(target, property);
            }

            return ReflectGet(target, key(property));
        },

        has(target, property) {
            return ReflectHas(target, key(property));
        },

        getOwnPropertyDescriptor(target, property) {
            return ReflectGetOwnPropertyDescriptor(target, key(property));
        },

        set(_target, property, value) {
            if (typeof property === 'symbol') {
                throw new TypeError('Cannot convert a Symbol value to a string');
            }

            return define(property, String(value));
        },

        defineProperty(_target, property, descriptor) {
            if ('get' in descriptor || 'set' in descriptor) {
                throw invalidEnvDescriptor('does not accept an accessor(getter/setter) descriptor');
            }

            if (!descriptor.writable || !descriptor.enumerable || !descriptor.configurable) {
                throw invalidEnvDescriptor(
                    'only accepts a configurable, writable, and enumerable data descriptor',
                );
            }

            if (typeof property === 'symbol') {
                throw new TypeError('Cannot convert a Symbol value to a string');
            }

            return define(property, String(descriptor.value));
        },

        deleteProperty(target, property) {
            const name = key(property);

            if (names !== undefined && typeof name === 'string') {
                MapPrototypeDelete(names, StringPrototypeToUpperCase(name));
            }

            ReflectDeleteProperty(target, name);

            return true;
        },
    });
}

export const argv = config.argv;
export const argv0 = config.argv0;
export const execArgv = config.execArgv;
export const execPath = config.execPath;
export const env = createEnv(config.env);
export const platform = config.platform;
export const arch = config.arch;
export const pid = config.pid;
export const ppid = config.ppid;
export const version = `v${config.tukiVersion}`;
export const versions: Record<string, string> = {
    tuki: config.tukiVersion,
};

// Builds without repository metadata omit the commit instead of reporting a placeholder.
if (config.tukiCommitHash !== undefined) {
    versions.tukiCommitHash = config.tukiCommitHash;
}

versions.libjs = config.libjsVersion;
export const release = {
    name: 'tuki',
};

// Like Node, the named export is not synchronized with `process.exitCode`.
export const exitCode = undefined;

export function loadEnvFile(path: string = '.env'): void {
    if (typeof path !== 'string') throw invalidType('path', 'of type string', path);
    let content: string;
    try {
        content = readEnvFile(path);
    } catch (error) {
        rethrowUvException(error);
    }
    const entries = parseEnvEntries(content);
    for (let index = 0; index < entries.length; index += 2) {
        const key = entries[index];
        if (!ObjectPrototypeHasOwnProperty(env, key)) env[key] = entries[index + 1];
    }
}

export function getBuiltinModule(id: string): unknown {
    if (typeof id !== 'string') throw invalidType('id', 'of type string', id);
    if (!isBuiltinModule(id)) return undefined;
    const name = StringPrototypeStartsWith(id, 'node:') ? id : 'node:' + id;
    const namespace = commonjsBuiltin(name);
    return ObjectPrototypeHasOwnProperty(namespace, 'default') ? namespace.default : namespace;
}

export function cwd(): string {
    return processCwd();
}

export function uptime(): number {
    return processUptime();
}

export function hrtime(time?: [number, number]): [number, number] {
    const now = processHrtime();

    if (time === undefined) {
        return now;
    }

    if (!ArrayIsArray(time)) {
        throw invalidType('time', 'an instance of Array', time);
    }

    if (time.length !== 2) {
        throw outOfRange('time', '2', time.length);
    }

    let seconds = now[0] - time[0];
    let nanoseconds = now[1] - time[1];

    if (nanoseconds < 0) {
        seconds -= 1;
        nanoseconds += 1e9;
    }

    return [seconds, nanoseconds];
}

hrtime.bigint = function bigint(): bigint {
    const now = processHrtime();

    return BigInt(now[0]) * 1_000_000_000n + BigInt(now[1]);
};

// LibJS has no public heap statistics, so every field except `rss` is 0.
export function memoryUsage() {
    const usage = processMemoryUsage();

    return {
        rss: usage[0],
        heapTotal: usage[1],
        heapUsed: usage[2],
        external: usage[3],
        arrayBuffers: usage[3],
    };
}

memoryUsage.rss = function rss(): number {
    return processRss();
};

export function nextTick(callback: Function, ...args: unknown[]): void {
    if (typeof callback !== 'function') {
        throw invalidType('callback', 'of type function', callback);
    }

    queueNextTick(callback, args.length > 0 ? args : undefined);
}

export function exit(code?: unknown): never {
    if (code !== undefined) {
        setExitCode(code);
    }

    return processExit(currentExitCode ?? 0);
}

export let send: ((...args: any[]) => boolean) | undefined;
export let disconnect: (() => void) | undefined;
export let connected: boolean | undefined;
export let channel: any;

const process = {
    get stdin() {
        return getStdio(0);
    },
    get stdout() {
        return getStdio(1);
    },
    get stderr() {
        return getStdio(2);
    },
    get send() { return send; },
    get disconnect() { return disconnect; },
    get connected() { return connected; },
    get channel() { return channel; },
    argv,
    argv0,
    execArgv,
    execPath,
    env,
    platform,
    arch,
    pid,
    ppid,
    version,
    versions,
    release,
    cwd,
    loadEnvFile,
    getBuiltinModule,
    uptime,
    hrtime,
    memoryUsage,
    nextTick,
    exit,
};

primordials.ObjectSetPrototypeOf(process, (EventEmitter as any).prototype);
primordials.ReflectApply(EventEmitter, process, []);
export function installProcessIpc(ipc: any): void {
    send = (...args: any[]) => primordials.ReflectApply(ipc.send, ipc, args);
    disconnect = () => { ipc.disconnect(); connected = ipc.connected; };
    connected = true;
    channel = ipc;
}

export function closeProcessIpc(): void {
    connected = false;
    channel = null;
}

// This module loads lazily, after user code may have changed array iteration.
function defineReadOnly(name: string, value: unknown): void {
    ObjectDefineProperty(process, name, {
        value,
        writable: false,
        enumerable: true,
        configurable: true,
    });
}

defineReadOnly('version', version);
defineReadOnly('versions', versions);

ObjectDefineProperty(process, 'exitCode', {
    get() {
        return currentExitCode;
    },
    set(code) {
        setExitCode(code);
    },
    enumerable: true,
    configurable: false,
});

ObjectDefineProperty(process, SymbolToStringTag, {
    value: 'process',
    writable: false,
    enumerable: false,
    configurable: true,
});

export default process;
