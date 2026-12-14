import { ReadStream, WriteStream, createReadStream, createWriteStream } from 'tuki:fs/file_streams';
export { ReadStream, WriteStream, createReadStream, createWriteStream };
import {
    open,
    openSync,
    close,
    closeSync,
    read,
    readSync,
    write,
    writeSync,
    readv,
    readvSync,
    writev,
    writevSync,
    fstat,
    fstatSync,
    fsync,
    fsyncSync,
    fdatasync,
    fdatasyncSync,
    ftruncate,
    ftruncateSync,
    fchmod,
    fchmodSync,
    fchown,
    fchownSync,
    futimes,
    futimesSync,
} from 'tuki:fs/fd_api';
export {
    open,
    openSync,
    close,
    closeSync,
    read,
    readSync,
    write,
    writeSync,
    readv,
    readvSync,
    writev,
    writevSync,
    fstat,
    fstatSync,
    fsync,
    fsyncSync,
    fdatasync,
    fdatasyncSync,
    ftruncate,
    ftruncateSync,
    fchmod,
    fchmodSync,
    fchown,
    fchownSync,
    futimes,
    futimesSync,
};
import { primordials } from 'tuki:core/primordials';
import { constants, toUnixTimestamp, validateCallback } from 'tuki:fs/helpers';
import { validateInteger } from 'tuki:node/errors';
import * as api from 'tuki:fs/path_api';
import promises from 'node:fs/promises';
import { Glob } from 'tuki:fs/glob';
import { Dir, opendir, opendirSync } from 'tuki:fs/dir';
import { unwatchFile, watch, watchFile } from 'tuki:fs/watchers';

const { ObjectDefineProperty, PromisePrototypeThen } = primordials;

export const { Stats, Dirent } = api;
export { constants, promises, Dir, opendir, opendirSync, unwatchFile, watch, watchFile };

function deliver(promise: Promise<unknown>, callback) {
    PromisePrototypeThen(
        promise,
        (value) => {
            if (value === undefined) {
                callback(null);
            } else {
                callback(null, value);
            }
        },
        (error) => {
            callback(error);
        },
    );
}

// Node resolves the callback from the last argument before validating anything else.
function lastCallback(optional, callback) {
    const resolved = typeof optional === 'function' ? optional : callback;

    validateCallback(resolved);

    return resolved;
}

function optionalArgument(optional) {
    return typeof optional === 'function' ? undefined : optional;
}

export function glob(pattern, options, callback) {
    callback = lastCallback(options, callback);
    const iterator = new Glob(pattern, optionalArgument(options)).glob();

    async function collect() {
        const results = [];
        for await (const entry of iterator) {
            primordials.ArrayPrototypePush(results, entry);
        }
        return results;
    }

    deliver(collect(), callback);
}

export function globSync(pattern, options?) {
    return new Glob(pattern, options).globSync();
}

export function access(path, mode, callback) {
    callback = lastCallback(mode, callback);
    deliver(api.accessAsync(path, optionalArgument(mode)), callback);
}

export const accessSync = api.accessSync;

export function appendFile(path, data, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.appendFileAsync(path, data, optionalArgument(options)), callback);
}

export const appendFileSync = api.appendFileSync;

export function chmod(path, mode, callback) {
    validateCallback(callback);
    deliver(api.chmodAsync(path, mode), callback);
}

export const chmodSync = api.chmodSync;

export const lchmod = api.hasLchmod
    ? function lchmod(path, mode, callback) {
          validateCallback(callback);
          deliver(api.lchmodAsync(path, mode), callback);
      }
    : undefined;

export const lchmodSync = api.hasLchmod ? api.lchmodSync : undefined;

export function chown(path, uid, gid, callback) {
    validateCallback(callback);
    deliver(api.chownAsync(path, uid, gid), callback);
}

export const chownSync = api.chownSync;

export function lchown(path, uid, gid, callback) {
    validateCallback(callback);
    deliver(api.lchownAsync(path, uid, gid), callback);
}

export const lchownSync = api.lchownSync;

export function cp(src, dest, options, callback?) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateCallback(callback);
    deliver(api.cpAsync(src, dest, options), callback);
}

export function cpSync(src, dest, options?) {
    api.cpSync(src, dest, options);
}

export function copyFile(src, dest, mode, callback) {
    callback = lastCallback(mode, callback);
    deliver(api.copyFileAsync(src, dest, optionalArgument(mode)), callback);
}

export const copyFileSync = api.copyFileSync;

export function exists(path, callback) {
    validateCallback(callback);

    let promise;

    try {
        promise = api.accessAsync(path, undefined);
    } catch {
        callback(false);

        return;
    }

    PromisePrototypeThen(
        promise,
        () => callback(true),
        () => callback(false),
    );
}

export const existsSync = api.existsSync;

export function link(existingPath, newPath, callback) {
    validateCallback(callback);
    deliver(api.linkAsync(existingPath, newPath), callback);
}

export const linkSync = api.linkSync;

export function lstat(path, options = { bigint: false }, callback?) {
    callback = lastCallback(options, callback);
    deliver(api.lstatAsync(path, optionalArgument(options)), callback);
}

export const lstatSync = api.lstatSync;

export function mkdir(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.mkdirAsync(path, optionalArgument(options)), callback);
}

export const mkdirSync = api.mkdirSync;

export function mkdtemp(prefix, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.mkdtempAsync(prefix, optionalArgument(options)), callback);
}

export const mkdtempSync = api.mkdtempSync;

export function readdir(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.readdirCallbackAsync(path, optionalArgument(options)), callback);
}

export const readdirSync = api.readdirSync;

export function readFile(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.readFileAsync(path, optionalArgument(options)), callback);
}

export const readFileSync = api.readFileSync;

export function readlink(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.readlinkAsync(path, optionalArgument(options)), callback);
}

export const readlinkSync = api.readlinkSync;

export function realpath(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.realpathAsync(path, optionalArgument(options), false), callback);
}

// Assignment keeps these functions anonymous, as in Node.
realpath.native = (path, options, callback) => {
    callback = lastCallback(options, callback);
    deliver(api.realpathAsync(path, optionalArgument(options), true), callback);
};

export function realpathSync(path, options) {
    return api.realpathSync(path, options, false);
}

realpathSync.native = (path, options) => api.realpathSync(path, options, true);

export function rename(oldPath, newPath, callback) {
    validateCallback(callback);
    deliver(api.renameAsync(oldPath, newPath), callback);
}

export const renameSync = api.renameSync;

export function rm(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.rmAsync(path, optionalArgument(options)), callback);
}

export const rmSync = api.rmSync;

export function rmdir(path, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.rmdirAsync(path, optionalArgument(options)), callback);
}

export const rmdirSync = api.rmdirSync;

export function stat(path, options = { bigint: false }, callback?) {
    callback = lastCallback(options, callback);
    deliver(api.statAsync(path, optionalArgument(options)), callback);
}

export const statSync = api.statSync;

export function symlink(target, path, type, callback) {
    callback = lastCallback(type, callback);
    deliver(api.symlinkAsync(target, path, optionalArgument(type)), callback);
}

export const symlinkSync = api.symlinkSync;

export function truncate(path, len, callback) {
    if (typeof len === 'function') {
        callback = len;
        len = 0;
    } else if (len === undefined) {
        len = 0;
    }

    // Unlike the other forms, the callback form checks the length before the file.
    validateInteger(len, 'len');
    validateCallback(callback);
    deliver(api.truncateAsync(path, len, true), callback);
}

export const truncateSync = api.truncateSync;

export function unlink(path, callback) {
    validateCallback(callback);
    deliver(api.unlinkAsync(path), callback);
}

export const unlinkSync = api.unlinkSync;

export function utimes(path, atime, mtime, callback) {
    validateCallback(callback);
    deliver(api.utimesAsync(path, atime, mtime), callback);
}

export const utimesSync = api.utimesSync;

export function lutimes(path, atime, mtime, callback) {
    validateCallback(callback);
    deliver(api.lutimesAsync(path, atime, mtime), callback);
}

export const lutimesSync = api.lutimesSync;

export { toUnixTimestamp as _toUnixTimestamp };

export function writeFile(path, data, options, callback) {
    callback = lastCallback(options, callback);
    deliver(api.writeFileAsync(path, data, optionalArgument(options)), callback);
}

export const writeFileSync = api.writeFileSync;

const fs = {
    ReadStream,
    WriteStream,
    createReadStream,
    createWriteStream,
    open,
    openSync,
    close,
    closeSync,
    read,
    readSync,
    write,
    writeSync,
    readv,
    readvSync,
    writev,
    writevSync,
    fstat,
    fstatSync,
    fsync,
    fsyncSync,
    fdatasync,
    fdatasyncSync,
    ftruncate,
    ftruncateSync,
    fchmod,
    fchmodSync,
    fchown,
    fchownSync,
    futimes,
    futimesSync,
    glob,
    globSync,
    access,
    accessSync,
    appendFile,
    appendFileSync,
    chmod,
    chmodSync,
    chown,
    chownSync,
    lchmod,
    lchmodSync,
    lchown,
    lchownSync,
    copyFile,
    copyFileSync,
    cp,
    cpSync,
    exists,
    existsSync,
    link,
    linkSync,
    lstat,
    lstatSync,
    mkdir,
    mkdirSync,
    mkdtemp,
    mkdtempSync,
    opendir,
    opendirSync,
    readdir,
    readdirSync,
    readFile,
    readFileSync,
    readlink,
    readlinkSync,
    realpath,
    realpathSync,
    rename,
    renameSync,
    rm,
    rmSync,
    rmdir,
    rmdirSync,
    stat,
    statSync,
    symlink,
    symlinkSync,
    truncate,
    truncateSync,
    unlink,
    unlinkSync,
    unwatchFile,
    utimes,
    utimesSync,
    lutimes,
    lutimesSync,
    watch,
    watchFile,
    writeFile,
    writeFileSync,
    Dir,
    Dirent,
    Stats,
    _toUnixTimestamp: toUnixTimestamp,
};

// Node defines these two after the functions, with the same descriptors.
ObjectDefineProperty(fs, 'constants', {
    value: constants,
    writable: false,
    enumerable: true,
    configurable: false,
});
ObjectDefineProperty(fs, 'promises', {
    get() {
        return promises;
    },
    enumerable: true,
    configurable: true,
});

export default fs;
