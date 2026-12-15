// node:wasi, following Node's lib/wasi.js. The syscalls are ops that work on the guest
// memory given to finalizeBindings().
import { primordials } from 'tuki:core/primordials';
import { emitWarning } from 'tuki:node/process-core';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateBoolean,
    validateFunction,
    validateInt32,
    validateObject,
    validateString,
} from 'tuki:node/errors';
import { nativeHandle } from 'tuki:wasm/bootstrap';
import * as ops from 'tuki:node-wasi/ops';

const {
    ArrayIsArray,
    ArrayPrototypeForEach,
    ArrayPrototypeMap,
    ArrayPrototypePush,
    Error,
    FunctionPrototypeBind,
    NumberIsInteger,
    ObjectDefineProperty,
    ObjectEntries,
    ReflectApply,
    String,
    StringPrototypeCharCodeAt,
    TypeError,
} = primordials;

type Op = (state: unknown, ...args: (number | bigint)[]) => number;

const EINVAL = 28;
// What an op returns when no memory has been set.
const NOT_STARTED = 0xffffffff;
const U64 = 0x49; // 'I'

// The signature of each syscall: 'i' for a u32 argument and 'I' for a u64 one.
const syscalls: readonly (readonly [string, Op, string])[] = [
    ['args_get', ops.wasiArgsGet, 'ii'],
    ['args_sizes_get', ops.wasiArgsSizesGet, 'ii'],
    ['clock_res_get', ops.wasiClockResGet, 'ii'],
    ['clock_time_get', ops.wasiClockTimeGet, 'iIi'],
    ['environ_get', ops.wasiEnvironGet, 'ii'],
    ['environ_sizes_get', ops.wasiEnvironSizesGet, 'ii'],
    ['fd_advise', ops.wasiFdAdvise, 'iIIi'],
    ['fd_allocate', ops.wasiFdAllocate, 'iII'],
    ['fd_close', ops.wasiFdClose, 'i'],
    ['fd_datasync', ops.wasiFdDatasync, 'i'],
    ['fd_fdstat_get', ops.wasiFdFdstatGet, 'ii'],
    ['fd_fdstat_set_flags', ops.wasiFdFdstatSetFlags, 'ii'],
    ['fd_fdstat_set_rights', ops.wasiFdFdstatSetRights, 'iII'],
    ['fd_filestat_get', ops.wasiFdFilestatGet, 'ii'],
    ['fd_filestat_set_size', ops.wasiFdFilestatSetSize, 'iI'],
    ['fd_filestat_set_times', ops.wasiFdFilestatSetTimes, 'iIIi'],
    ['fd_pread', ops.wasiFdPread, 'iiiIi'],
    ['fd_prestat_get', ops.wasiFdPrestatGet, 'ii'],
    ['fd_prestat_dir_name', ops.wasiFdPrestatDirName, 'iii'],
    ['fd_pwrite', ops.wasiFdPwrite, 'iiiIi'],
    ['fd_read', ops.wasiFdRead, 'iiii'],
    ['fd_readdir', ops.wasiFdReaddir, 'iiiIi'],
    ['fd_renumber', ops.wasiFdRenumber, 'ii'],
    ['fd_seek', ops.wasiFdSeek, 'iIii'],
    ['fd_sync', ops.wasiFdSync, 'i'],
    ['fd_tell', ops.wasiFdTell, 'ii'],
    ['fd_write', ops.wasiFdWrite, 'iiii'],
    ['path_create_directory', ops.wasiPathCreateDirectory, 'iii'],
    ['path_filestat_get', ops.wasiPathFilestatGet, 'iiiii'],
    ['path_filestat_set_times', ops.wasiPathFilestatSetTimes, 'iiiiIIi'],
    ['path_link', ops.wasiPathLink, 'iiiiiii'],
    ['path_open', ops.wasiPathOpen, 'iiiiiIIii'],
    ['path_readlink', ops.wasiPathReadlink, 'iiiiii'],
    ['path_remove_directory', ops.wasiPathRemoveDirectory, 'iii'],
    ['path_rename', ops.wasiPathRename, 'iiiiii'],
    ['path_symlink', ops.wasiPathSymlink, 'iiiii'],
    ['path_unlink_file', ops.wasiPathUnlinkFile, 'iii'],
    ['poll_oneoff', ops.wasiPollOneoff, 'iiii'],
    ['proc_exit', ops.wasiProcExit, 'i'],
    ['proc_raise', ops.wasiProcRaise, 'i'],
    ['random_get', ops.wasiRandomGet, 'ii'],
    ['sched_yield', ops.wasiSchedYield, ''],
    ['sock_accept', ops.wasiSockAccept, 'iii'],
    ['sock_recv', ops.wasiSockRecv, 'iiiiii'],
    ['sock_send', ops.wasiSockSend, 'iiiii'],
    ['sock_shutdown', ops.wasiSockShutdown, 'ii'],
];

// uvwasi_embedder_err_code_to_string(), indexed by WASI errno.
const errnoNames = [
    'ESUCCESS',
    'E2BIG',
    'EACCES',
    'EADDRINUSE',
    'EADDRNOTAVAIL',
    'EAFNOSUPPORT',
    'EAGAIN',
    'EALREADY',
    'EBADF',
    'EBADMSG',
    'EBUSY',
    'ECANCELED',
    'ECHILD',
    'ECONNABORTED',
    'ECONNREFUSED',
    'ECONNRESET',
    'EDEADLK',
    'EDESTADDRREQ',
    'EDOM',
    'EDQUOT',
    'EEXIST',
    'EFAULT',
    'EFBIG',
    'EHOSTUNREACH',
    'EIDRM',
    'EILSEQ',
    'EINPROGRESS',
    'EINTR',
    'EINVAL',
    'EIO',
    'EISCONN',
    'EISDIR',
    'ELOOP',
    'EMFILE',
    'EMLINK',
    'EMSGSIZE',
    'EMULTIHOP',
    'ENAMETOOLONG',
    'ENETDOWN',
    'ENETRESET',
    'ENETUNREACH',
    'ENFILE',
    'ENOBUFS',
    'ENODEV',
    'ENOENT',
    'ENOEXEC',
    'ENOLCK',
    'ENOLINK',
    'ENOMEM',
    'ENOMSG',
    'ENOPROTOOPT',
    'ENOSPC',
    'ENOSYS',
    'ENOTCONN',
    'ENOTDIR',
    'ENOTEMPTY',
    'ENOTRECOVERABLE',
    'ENOTSOCK',
    'ENOTSUP',
    'ENOTTY',
    'ENXIO',
    'EOVERFLOW',
    'EOWNERDEAD',
    'EPERM',
    'EPIPE',
    'EPROTO',
    'EPROTONOSUPPORT',
    'EPROTOTYPE',
    'ERANGE',
    'EROFS',
    'ESPIPE',
    'ESRCH',
    'ESTALE',
    'ETIMEDOUT',
    'ETXTBSY',
    'EXDEV',
    'ENOTCAPABLE',
];

const kExitCode = Symbol('kExitCode');
const kSetMemory = Symbol('kSetMemory');
const kStarted = Symbol('kStarted');
const kInstance = Symbol('kInstance');
const kBindingName = Symbol('kBindingName');
const kState = Symbol('kState');
const kEmptyObject: Options = { __proto__: null } as Options;

emitWarning('WASI is an experimental feature and might change at any time', 'ExperimentalWarning');

function notStarted() {
    return codedError(Error, 'ERR_WASI_NOT_STARTED', 'wasi.start() has not been called');
}

function initError(errno: number) {
    const code = `UVWASI_${errnoNames[errno] ?? 'UNKNOWN_ERROR'}`;
    const error = new Error(`${code}, uvwasi_init`) as Error & Record<string, unknown>;

    error.errno = errno;
    error.code = code;
    error.syscall = 'uvwasi_init';

    return error;
}

// Node passes a u32 argument on only if it is a uint32 Number. WebAssembly passes i32
// values as signed Numbers, which Node's fast path takes as their unsigned bits.
function isU32(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        NumberIsInteger(value) &&
        value >= -2147483648 &&
        value <= 4294967295
    );
}

// The import object functions. As in Node, each returns EINVAL if it gets the wrong
// number or types of arguments.
class Binding {
    [kState]: unknown;

    constructor(state: unknown) {
        this[kState] = state;

        // Node defines this on the instance, so deleting it leaves none on the prototype.
        ObjectDefineProperty(this, '_setMemory', {
            value: _setMemory,
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
}

function _setMemory(this: Binding, memory: unknown) {
    if (arguments.length !== 1 || !ops.wasiSetMemory(this[kState], nativeHandle(memory))) {
        throw codedError(
            TypeError,
            'ERR_INVALID_ARG_TYPE',
            '"instance.exports.memory" property must be a WebAssembly.Memory object',
        );
    }
}

function defineSyscall(name: string, op: Op, signature: string) {
    const arity = signature.length;
    const syscall = function (this: Binding, ...args: unknown[]) {
        if (args.length !== arity) return EINVAL;

        const converted: unknown[] = [this[kState]];

        for (let index = 0; index < arity; index++) {
            const value = args[index];

            if (StringPrototypeCharCodeAt(signature, index) === U64) {
                if (typeof value !== 'bigint') return EINVAL;
                ArrayPrototypePush(converted, value);
            } else {
                if (!isU32(value)) return EINVAL;
                ArrayPrototypePush(converted, value >>> 0);
            }
        }

        const result = ReflectApply(op, undefined, converted) as number;
        if (result === NOT_STARTED) throw notStarted();

        // proc_exit() returns nothing in Node.
        return name === 'proc_exit' ? undefined : result;
    };

    ObjectDefineProperty(syscall, 'name', { value: name });
    ObjectDefineProperty(syscall, 'length', { value: arity });
    ObjectDefineProperty(Binding.prototype, name, {
        value: syscall,
        enumerable: true,
        writable: true,
        configurable: true,
    });
}

ArrayPrototypeForEach(syscalls, ([name, op, signature]) => defineSyscall(name, op, signature));

function validateArray(value: unknown, name: string): asserts value is unknown[] {
    if (!ArrayIsArray(value)) throw invalidArgType(name, 'an instance of Array', value);
}

function validateUndefined(value: unknown, name: string) {
    if (value !== undefined) throw invalidArgType(name, 'undefined', value);
}

interface Options {
    version?: unknown;
    args?: unknown;
    env?: unknown;
    preopens?: unknown;
    stdin?: unknown;
    stdout?: unknown;
    stderr?: unknown;
    returnOnExit?: unknown;
}

interface Instance {
    exports: Record<string, unknown>;
}

export class WASI {
    wasiImport: Record<string, Function>;
    [kBindingName]: string;
    [kSetMemory]: (memory: unknown) => void;
    [kStarted]: boolean;
    [kExitCode]: number;
    [kInstance]: Instance | undefined;

    constructor(options: Options = kEmptyObject) {
        validateObject(options, 'options');
        validateString(options.version, 'options.version');

        switch (options.version) {
            case 'unstable':
                this[kBindingName] = 'wasi_unstable';
                break;
            case 'preview1':
                this[kBindingName] = 'wasi_snapshot_preview1';
                break;
            default:
                throw invalidArgValue(
                    'options.version',
                    options.version,
                    'unsupported WASI version',
                );
        }

        if (options.args !== undefined) validateArray(options.args, 'options.args');
        const args = ArrayPrototypeMap((options.args as unknown[]) || [], String);

        const env: string[] = [];
        if (options.env !== undefined) {
            validateObject(options.env, 'options.env');
            ArrayPrototypeForEach(ObjectEntries(options.env), ({ 0: key, 1: value }) => {
                if (value !== undefined) ArrayPrototypePush(env, `${key}=${value}`);
            });
        }

        const preopens: string[] = [];
        if (options.preopens !== undefined) {
            validateObject(options.preopens, 'options.preopens');
            ArrayPrototypeForEach(ObjectEntries(options.preopens), ({ 0: key, 1: value }) => {
                ArrayPrototypePush(preopens, String(key), String(value));
            });
        }

        const { stdin = 0, stdout = 1, stderr = 2 } = options;
        validateInt32(stdin, 'options.stdin', 0);
        validateInt32(stdout, 'options.stdout', 0);
        validateInt32(stderr, 'options.stderr', 0);

        const state = ops.wasiNew(args, env, preopens, stdin, stdout, stderr);
        if (typeof state === 'number') throw initError(state);

        const wrap = new Binding(state) as unknown as Record<string, Function>;

        for (const prop in wrap) {
            wrap[prop] = FunctionPrototypeBind(wrap[prop], wrap);
        }

        let returnOnExit = true;
        if (options.returnOnExit !== undefined) {
            validateBoolean(options.returnOnExit, 'options.returnOnExit');
            returnOnExit = options.returnOnExit;
        }
        if (returnOnExit) wrap.proc_exit = FunctionPrototypeBind(wasiReturnOnProcExit, this);

        this[kSetMemory] = wrap._setMemory as (memory: unknown) => void;
        delete wrap._setMemory;
        this.wasiImport = wrap;
        this[kStarted] = false;
        this[kExitCode] = 0;
        this[kInstance] = undefined;
    }

    finalizeBindings(
        instance: Instance,
        { memory = (instance as Instance | undefined)?.exports?.memory } = {} as {
            memory?: unknown;
        },
    ) {
        if (this[kStarted]) {
            throw codedError(
                Error,
                'ERR_WASI_ALREADY_STARTED',
                'WASI instance has already started',
            );
        }

        validateObject(instance, 'instance');
        validateObject(instance.exports, 'instance.exports');

        this[kSetMemory](memory);

        this[kInstance] = instance;
        this[kStarted] = true;
    }

    // Must not export _initialize, must export _start.
    start(instance: Instance) {
        this.finalizeBindings(instance);

        const { _start, _initialize } = (this[kInstance] as Instance).exports;

        validateFunction(_start, 'instance.exports._start');
        validateUndefined(_initialize, 'instance.exports._initialize');

        try {
            _start();
        } catch (error) {
            if (error !== kExitCode) throw error;
        }

        return this[kExitCode];
    }

    // Must not export _start, may optionally export _initialize.
    initialize(instance: Instance) {
        this.finalizeBindings(instance);

        const { _start, _initialize } = (this[kInstance] as Instance).exports;

        validateUndefined(_start, 'instance.exports._start');

        if (_initialize !== undefined) {
            validateFunction(_initialize, 'instance.exports._initialize');
            _initialize();
        }
    }

    getImportObject() {
        return { [this[kBindingName]]: this.wasiImport };
    }
}

// Throwing unwinds the guest without ending the process, and start() then returns the
// recorded exit code.
function wasiReturnOnProcExit(this: WASI, code: number) {
    this[kExitCode] = code;
    throw kExitCode;
}

export default { WASI };
