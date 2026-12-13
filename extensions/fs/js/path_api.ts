import { pathSync, pathAsync, appendSync, appendAsync } from 'tuki:fs/ops';
import { primordials } from 'tuki:core/primordials';
import {
    invalidArgType,
    invalidArgValue,
    validateInteger,
    validateBoolean,
} from 'tuki:node/errors';
import { bufferFrom, bufferToString, Buffer } from 'tuki:node/buffer';
import { writeData, validateCallback } from 'tuki:fs/helpers';

const {
    Error: ErrorCtor,
    Date: DateCtor,
    ObjectFreeze,
    ObjectKeys,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    JSONParse,
    ReflectApply,
    PromisePrototypeThen,
    PromiseReject,
    StringPrototypeIncludes,
    RegExpPrototypeExec,
} = primordials;
const isBuffer = Buffer.isBuffer;
const isEncoding = Buffer.isEncoding;

export const constants = ObjectFreeze({
    F_OK: 0,
    X_OK: 1,
    W_OK: 2,
    R_OK: 4,
    COPYFILE_EXCL: 1,
    COPYFILE_FICLONE: 2,
    COPYFILE_FICLONE_FORCE: 4,
});

class FileType {
    #kind: number;

    constructor(kind: number) {
        this.#kind = kind;
    }

    isFile() {
        return this.#kind === 1;
    }
    isDirectory() {
        return this.#kind === 2;
    }
    isSymbolicLink() {
        return this.#kind === 3;
    }
    isBlockDevice() {
        return this.#kind === 4;
    }
    isCharacterDevice() {
        return this.#kind === 5;
    }
    isFIFO() {
        return this.#kind === 6;
    }
    isSocket() {
        return this.#kind === 7;
    }
}

export class Stats extends FileType {
    declare size: number;
    declare mode: number;
    declare atime: Date;
    declare mtime: Date;
    declare ctime: Date;
    declare birthtime: Date;

    constructor(data: any = {}) {
        super(data.kind);
        const keys = ObjectKeys(data);

        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];

            if (key !== 'kind') this[key] = data[key];
        }

        this.atime = new DateCtor(data.atimeMs);
        this.mtime = new DateCtor(data.mtimeMs);
        this.ctime = new DateCtor(data.ctimeMs);
        this.birthtime = new DateCtor(data.birthtimeMs);
    }
}

export class Dirent extends FileType {
    name: string | Uint8Array;
    parentPath: string;
    path: string;

    constructor(name, kind, parentPath) {
        super(kind);
        this.name = name;
        this.parentPath = parentPath;
        this.path = parentPath;
    }
}

function pathValue(value, name = 'path') {
    if (isBuffer(value)) value = ReflectApply(bufferToString, value, ['utf8']);
    if (typeof value !== 'string') {
        throw invalidArgType(name, 'of type string or an instance of Buffer', value);
    }
    if (StringPrototypeIncludes(value, '\0')) {
        throw invalidArgValue(name, value, 'must be a string without null bytes');
    }
    return value;
}

function optionsObject(options) {
    if (options == null) return {};
    if (typeof options !== 'object') throw invalidArgType('options', 'of type object', options);
    return options;
}

function boolOption(options, name) {
    const value = options[name];
    if (value === undefined) return false;
    validateBoolean(value, 'options.' + name);
    return value;
}

function parseMode(value, fallback, name = 'mode') {
    if (value === undefined) return fallback;
    if (typeof value === 'string' && RegExpPrototypeExec(/^[0-7]+$/, value)) {
        let mode = 0;
        for (let i = 0; i < value.length; i++) mode = mode * 8 + +value[i];
        value = mode;
    }
    validateInteger(value, name, 0, 0xffffffff);
    return value;
}

function encodingOption(options) {
    const encoding = typeof options === 'string' ? options : optionsObject(options).encoding;
    if (encoding == null || encoding === '') return 'utf8';
    if (typeof encoding !== 'string') {
        throw invalidArgType('encoding', 'of type string', encoding);
    }
    if (encoding !== 'buffer' && !isEncoding(encoding)) {
        throw invalidArgValue('encoding', encoding, 'is invalid');
    }
    return encoding;
}

function encodeName(name, encoding) {
    if (encoding === 'utf8' || encoding === 'utf-8') return name;
    const buffer = bufferFrom(name, 'utf8');
    return encoding === 'buffer' ? buffer : ReflectApply(bufferToString, buffer, [encoding]);
}

function decode(result, operation, path, dest, ignoreMissing = false) {
    const response = JSONParse(result);
    if (!response.error) return response.value;
    const code = response.error.code;
    if (ignoreMissing && code === 'ENOENT') return undefined;
    const syscall =
        operation === 'copyfile' ? 'copyfile' : operation === 'appendFile' ? 'open' : operation;
    const error: Error & { code?: string; syscall?: string; path?: string; dest?: string } =
        new ErrorCtor(
            code +
                ': ' +
                response.error.message +
                ', ' +
                syscall +
                " '" +
                path +
                "'" +
                (dest === '' ? '' : " -> '" + dest + "'"),
        );
    error.code = code;
    error.syscall = syscall;
    error.path = path;
    if (dest !== '') error.dest = dest;
    throw error;
}

function request(operation, args, asyncMode, ignoreMissing = false) {
    const path = pathValue(args[0], operation === 'mkdtemp' ? 'prefix' : 'path');
    let dest = '';
    let flags = 0;
    let mode = 0;
    let length = 0;
    let encoding = 'utf8';
    let withFileTypes = false;
    let recursive = false;
    let bytes;
    let flag;

    switch (operation) {
        case 'stat':
        case 'lstat': {
            const options = optionsObject(args[1]);
            if (boolOption(options, 'bigint')) {
                throw invalidArgValue('options.bigint', true, 'is not supported');
            }
            if (!asyncMode && options.throwIfNoEntry === false) ignoreMissing = true;
            break;
        }
        case 'readdir': {
            encoding = encodingOption(args[1]);
            const options = typeof args[1] === 'string' ? {} : optionsObject(args[1]);
            recursive = boolOption(options, 'recursive');
            withFileTypes = boolOption(options, 'withFileTypes');
            flags = recursive ? 1 : 0;
            break;
        }
        case 'mkdir': {
            const options =
                typeof args[1] === 'number' || typeof args[1] === 'string'
                    ? { mode: args[1] }
                    : optionsObject(args[1]);
            flags = boolOption(options, 'recursive') ? 1 : 0;
            mode = parseMode(options.mode, 0o777);
            break;
        }
        case 'rm': {
            const options = optionsObject(args[1]);
            flags =
                (boolOption(options, 'recursive') ? 1 : 0) | (boolOption(options, 'force') ? 2 : 0);
            break;
        }
        case 'rmdir':
            if (boolOption(optionsObject(args[1]), 'recursive')) {
                throw invalidArgValue(
                    'options.recursive',
                    true,
                    'is not supported; use rm instead',
                );
            }
            break;
        case 'access':
            mode = args[1] === undefined ? 0 : args[1];
            validateInteger(mode, 'mode', 0, 7);
            break;
        case 'chmod':
            if (args[1] === undefined)
                throw invalidArgType('mode', 'of type number or string', args[1]);
            mode = parseMode(args[1], 0);
            break;
        case 'truncate':
            length = args[1] === undefined ? 0 : args[1];
            validateInteger(length, 'len');
            if (length < 0) length = 0;
            break;
        case 'realpath':
        case 'readlink':
        case 'mkdtemp':
            encoding = encodingOption(args[1]);
            break;
        case 'rename':
        case 'link':
        case 'copyfile':
        case 'symlink':
            dest = pathValue(args[1], 'dest');
            if (operation === 'copyfile') {
                flags = args[2] === undefined ? 0 : args[2];
                validateInteger(flags, 'mode', 0, 7);
                if (flags & constants.COPYFILE_FICLONE_FORCE) {
                    throw invalidArgValue('mode', flags, 'requests unsupported forced reflinking');
                }
            }
            if (operation === 'symlink' && args[2] != null) {
                const type = args[2];
                if (type !== 'file' && type !== 'dir') {
                    throw invalidArgValue('type', type, 'must be file or dir');
                }
                flags = type === 'dir' ? 1 : 2;
            }
            break;
        case 'appendFile': {
            const options =
                typeof args[2] === 'string' ? { encoding: args[2] } : optionsObject(args[2]);
            flag = options.flag === undefined ? 'a' : options.flag;
            if (typeof flag !== 'string') throw invalidArgType('flag', 'of type string', flag);
            mode = parseMode(options.mode, 0o666);
            bytes = writeData(args[1], options);
            break;
        }
    }

    function finish(result) {
        const value = decode(result, operation, path, dest, ignoreMissing);
        if (value == null) return undefined;
        if (operation === 'stat' || operation === 'lstat') return new Stats(value);
        if (operation === 'readdir') {
            const entries = [];
            for (let i = 0; i < value.length; i++) {
                const entry = value[i];
                ArrayPrototypePush(
                    entries,
                    withFileTypes
                        ? new Dirent(encodeName(entry.name, encoding), entry.kind, entry.path)
                        : encodeName(recursive ? entry.relative : entry.name, encoding),
                );
            }
            return entries;
        }
        if (operation === 'realpath' || operation === 'readlink' || operation === 'mkdtemp') {
            return encodeName(value, encoding);
        }
        return value;
    }

    if (operation === 'appendFile') {
        return asyncMode
            ? PromisePrototypeThen(appendAsync(path, bytes, flag, mode), finish)
            : finish(appendSync(path, bytes, flag, mode));
    }
    return asyncMode
        ? PromisePrototypeThen(pathAsync(operation, path, dest, flags, mode, length), finish)
        : finish(pathSync(operation, path, dest, flags, mode, length));
}

export function syncOperation(operation) {
    return (...args) => request(operation, args, false);
}

export function promiseOperation(operation) {
    return (...args) => {
        try {
            return request(operation, args, true);
        } catch (error) {
            return PromiseReject(error);
        }
    };
}

export function callbackOperation(operation, required, optional = false) {
    return (...args) => {
        const index = optional && typeof args[required] !== 'function' ? required + 1 : required;
        const callback = args[index];
        validateCallback(callback);
        const values = ArrayPrototypeSlice(args, 0, index);
        const promise = request(operation, values, true);
        PromisePrototypeThen(
            promise,
            (value) => {
                if (value === undefined) callback(null);
                else callback(null, value);
            },
            (error) => callback(error),
        );
    };
}

export function existsSync(path) {
    try {
        request('access', [path], false);
        return true;
    } catch {
        return false;
    }
}

export function exists(path, callback) {
    validateCallback(callback);
    const promise = promiseOperation('access')(path);
    PromisePrototypeThen(
        promise,
        () => callback(true),
        () => callback(false),
    );
}
