// Argument handling shared by node:fs and node:fs/promises, following Node's
// lib/internal/fs/utils.js and lib/internal/url.js.

import { primordials } from 'tuki:core/primordials';
import { bufferFrom, bufferToString, fromBytes, Buffer } from 'tuki:node/buffer';
import { nativeBytes, isUint8Array } from 'tuki:encoding/bytes';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    isErrorContext,
    systemError,
    uvException,
    validateFunction,
    validateInt32,
    validateUint32,
} from 'tuki:node/errors';
import { platform } from 'node:process';
import { fsConstants } from 'tuki:fs/ops';

const {
    RangeError,
    TypeError,
    ArrayBufferIsView,
    DecodeURIComponent,
    ObjectSetPrototypeOf,
    ReflectApply,
    RegExpPrototypeExec,
    NumberParseInt,
    StringPrototypeCharCodeAt,
    StringPrototypeIncludes,
    StringPrototypeReplace,
    StringPrototypeSlice,
} = primordials;
const isEncoding = Buffer.isEncoding;
const isWindows = platform === 'win32';

export const constants = ObjectSetPrototypeOf(fsConstants(), null);

const { O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_SYNC, O_TRUNC, O_WRONLY } = constants;

// Node's EISDIR value, which is 21 on every supported platform.
const EISDIR = 21;

/** Converts a native error context into the error Node throws for it. */
export function fsError(value: unknown) {
    if (!isErrorContext(value)) {
        return value;
    }

    // Node reports `rm` on a directory without `recursive` as a SystemError.
    if (value.syscall === 'rm' && value.code === 'EISDIR') {
        return systemError('ERR_FS_EISDIR', {
            code: 'EISDIR',
            message: 'is a directory',
            path: value.path,
            syscall: 'rm',
            errno: EISDIR,
        });
    }

    return uvException(value);
}

export function rethrowFsError(value: unknown): never {
    throw fsError(value);
}

function isURL(value) {
    return Boolean(
        value != null &&
        value.href &&
        value.protocol &&
        value.auth === undefined &&
        value.path === undefined,
    );
}

function hasEncodedSeparator(pathname: string) {
    for (let index = 0; index < pathname.length; index++) {
        if (pathname[index] !== '%') {
            continue;
        }

        const third = StringPrototypeCharCodeAt(pathname, index + 2) | 0x20;

        if (pathname[index + 1] === '2' && third === 102) {
            return true;
        }

        if (isWindows && pathname[index + 1] === '5' && third === 99) {
            return true;
        }
    }

    return false;
}

function fileURLToPath(url) {
    if (url.protocol !== 'file:') {
        throw codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file');
    }

    const hostname = url.hostname;
    const pathname = url.pathname;

    if (hasEncodedSeparator(pathname)) {
        throw codedError(
            TypeError,
            'ERR_INVALID_FILE_URL_PATH',
            isWindows
                ? 'File URL path must not include encoded \\ or / characters'
                : 'File URL path must not include encoded / characters',
        );
    }

    if (!isWindows) {
        if (hostname !== '') {
            throw codedError(
                TypeError,
                'ERR_INVALID_FILE_URL_HOST',
                `File URL host must be "localhost" or empty on ${platform}`,
            );
        }

        return DecodeURIComponent(pathname);
    }

    const path = DecodeURIComponent(StringPrototypeReplace(pathname, /\//g, '\\'));

    if (hostname !== '') {
        return `\\\\${hostname}${path}`;
    }

    const letter = StringPrototypeCharCodeAt(path, 1) | 0x20;

    if (letter < 97 || letter > 122 || path[2] !== ':') {
        throw codedError(TypeError, 'ERR_INVALID_FILE_URL_PATH', 'File URL path must be absolute');
    }

    return StringPrototypeSlice(path, 1);
}

/** Converts file URLs without validating other values, as Node's glob cwd handling does. */
export function toPathIfFileURL(value) {
    return isURL(value) ? fileURLToPath(value) : value;
}

/** Accepts a string, Buffer, Uint8Array or file URL and returns the path as a string. */
export function getValidatedPath(value, name = 'path'): string {
    let path = toPathIfFileURL(value);

    if (typeof path !== 'string') {
        if (!isUint8Array(path)) {
            throw invalidArgType(name, 'of type string or an instance of Buffer or URL', value);
        }

        path = ReflectApply(bufferToString, path, ['utf8']);
    }

    if (StringPrototypeIncludes(path, '\u0000')) {
        throw invalidArgValue(
            name,
            path,
            'must be a string, Uint8Array, or URL without null bytes',
        );
    }

    return path;
}

/** Node's `getOptions`: a string sets the encoding, and other primitives are rejected. */
export function getOptions(options, defaults: any = {}) {
    if (options == null || typeof options === 'function') {
        return defaults;
    }

    if (typeof options === 'string') {
        options = { ...defaults, encoding: options };
    } else if (typeof options !== 'object') {
        throw invalidArgType('options', 'one of type string or object', options);
    }

    if (options.encoding !== 'buffer') {
        assertEncoding(options.encoding);
    }

    return options;
}

function assertEncoding(encoding) {
    if (encoding && !isEncoding(encoding)) {
        throw invalidArgValue('encoding', encoding, 'is invalid encoding');
    }
}

/** Node's `stringToFlags`, which converts flag strings with `fs.constants`. */
export function stringToFlags(flags, name = 'flags'): number {
    if (typeof flags === 'number') {
        validateInt32(flags, name);

        return flags + 0;
    }

    if (flags == null) {
        return O_RDONLY;
    }

    // O_SYNC is undefined on Windows, where Node ignores it.
    const sync = O_SYNC | 0;

    switch (flags) {
        case 'r':
            return O_RDONLY;
        case 'rs':
        case 'sr':
            return O_RDONLY | sync;
        case 'r+':
            return O_RDWR;
        case 'rs+':
        case 'sr+':
            return O_RDWR | sync;
        case 'w':
            return O_TRUNC | O_CREAT | O_WRONLY;
        case 'wx':
        case 'xw':
            return O_TRUNC | O_CREAT | O_WRONLY | O_EXCL;
        case 'w+':
            return O_TRUNC | O_CREAT | O_RDWR;
        case 'wx+':
        case 'xw+':
            return O_TRUNC | O_CREAT | O_RDWR | O_EXCL;
        case 'a':
            return O_APPEND | O_CREAT | O_WRONLY;
        case 'ax':
        case 'xa':
            return O_APPEND | O_CREAT | O_WRONLY | O_EXCL;
        case 'as':
        case 'sa':
            return O_APPEND | O_CREAT | O_WRONLY | sync;
        case 'a+':
            return O_APPEND | O_CREAT | O_RDWR;
        case 'ax+':
        case 'xa+':
            return O_APPEND | O_CREAT | O_RDWR | O_EXCL;
        case 'as+':
        case 'sa+':
            return O_APPEND | O_CREAT | O_RDWR | sync;
    }

    throw invalidArgValue('flags', flags, 'is invalid');
}

const modeDescription = 'must be a 32-bit unsigned integer or an octal string';

/** Node's `parseFileMode`: accepts a 32-bit unsigned integer or an octal string. */
export function parseFileMode(value, name: string, fallback?: number): number {
    value ??= fallback;

    if (typeof value === 'string') {
        if (RegExpPrototypeExec(/^[0-7]+$/, value) === null) {
            throw invalidArgValue(name, value, modeDescription);
        }

        value = NumberParseInt(value, 8);
    }

    validateUint32(value, name);

    return value;
}

/** The mode check Node 24 performs in C++ for `access` and `copyFile`. */
export function getValidMode(mode, fallback: number): number {
    if (mode == null) {
        return fallback;
    }

    if (typeof mode !== 'number') {
        throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'mode must be int32 or null/undefined');
    }

    const value = mode | 0;

    if (value < 0 || value > 7) {
        throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'mode is out of range: >= 0 && <= 7');
    }

    return value;
}

export function validateCallback(callback) {
    validateFunction(callback, 'cb');
}

export function readResult(bytes, encoding) {
    // An empty encoding means a Buffer, as in Node.
    if (!encoding || encoding === 'buffer') {
        return fromBytes(bytes);
    }

    return ReflectApply(bufferToString, fromBytes(bytes), [encoding]);
}

/** Node accepts strings and ArrayBuffer views as file data. */
export function writeData(data, encoding) {
    if (ArrayBufferIsView(data)) {
        return nativeBytes(data);
    }

    if (typeof data !== 'string') {
        throw invalidArgType(
            'data',
            'of type string or an instance of Buffer, TypedArray, or DataView',
            data,
        );
    }

    return nativeBytes(bufferFrom(data, encoding || 'utf8'));
}

/** Returns a name or path in the requested encoding. */
export function encodeName(name: string, encoding) {
    if (!encoding || encoding === 'utf8' || encoding === 'utf-8') {
        return name;
    }

    const buffer = bufferFrom(name, 'utf8');

    if (encoding === 'buffer') {
        return buffer;
    }

    return ReflectApply(bufferToString, buffer, [encoding]);
}
