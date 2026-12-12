import {
    readFileSync as opReadFileSync,
    writeFileSync as opWriteFileSync,
    readFileAsync,
    writeFileAsync,
} from 'tuki:fs/ops';
import { primordials } from 'tuki:core/primordials';
import { readEncoding, readResult, writeData, validateCallback } from 'tuki:fs/helpers';

import {
    callbackOperation,
    syncOperation,
    constants,
    Stats,
    Dirent,
    exists,
    existsSync,
} from 'tuki:fs/path_api';
import promises from 'node:fs/promises';

const { PromisePrototypeThen } = primordials;

export function readFile(path, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateCallback(callback);

    const encoding = readEncoding(options);

    PromisePrototypeThen(
        readFileAsync(path),
        (bytes) => {
            callback(null, readResult(bytes, encoding));
        },
        (error) => {
            callback(error);
        },
    );
}

export function writeFile(path, data, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateCallback(callback);

    const bytes = writeData(data, options);

    PromisePrototypeThen(
        writeFileAsync(path, bytes),
        () => {
            callback(null);
        },
        (error) => {
            callback(error);
        },
    );
}

export function readFileSync(path, options) {
    const encoding = readEncoding(options);

    return readResult(opReadFileSync(path), encoding);
}

export function writeFileSync(path, data, options) {
    return opWriteFileSync(path, writeData(data, options));
}

export { constants, Stats, Dirent, exists, existsSync, promises };

export const access = callbackOperation('access', 1, true);
export const accessSync = syncOperation('access');

export const appendFile = callbackOperation('appendFile', 2, true);
export const appendFileSync = syncOperation('appendFile');

export const chmod = callbackOperation('chmod', 2);
export const chmodSync = syncOperation('chmod');

export const copyFile = callbackOperation('copyfile', 2, true);
export const copyFileSync = syncOperation('copyfile');

export const link = callbackOperation('link', 2);
export const linkSync = syncOperation('link');

export const lstat = callbackOperation('lstat', 1, true);
export const lstatSync = syncOperation('lstat');

export const mkdir = callbackOperation('mkdir', 1, true);
export const mkdirSync = syncOperation('mkdir');

export const mkdtemp = callbackOperation('mkdtemp', 1, true);
export const mkdtempSync = syncOperation('mkdtemp');

export const readdir = callbackOperation('readdir', 1, true);
export const readdirSync = syncOperation('readdir');

export const readlink = callbackOperation('readlink', 1, true);
export const readlinkSync = syncOperation('readlink');

export const realpath = callbackOperation('realpath', 1, true);
export const realpathSync = syncOperation('realpath');

export const rename = callbackOperation('rename', 2);
export const renameSync = syncOperation('rename');

export const rm = callbackOperation('rm', 1, true);
export const rmSync = syncOperation('rm');

export const rmdir = callbackOperation('rmdir', 1, true);
export const rmdirSync = syncOperation('rmdir');

export const stat = callbackOperation('stat', 1, true);
export const statSync = syncOperation('stat');

export const symlink = callbackOperation('symlink', 2, true);
export const symlinkSync = syncOperation('symlink');

export const truncate = callbackOperation('truncate', 1, true);
export const truncateSync = syncOperation('truncate');

export const unlink = callbackOperation('unlink', 1);
export const unlinkSync = syncOperation('unlink');

export default {
    constants,
    Stats,
    Dirent,
    exists,
    existsSync,
    promises,
    readFile,
    readFileSync,
    writeFile,
    writeFileSync,
    access,
    accessSync,
    appendFile,
    appendFileSync,
    chmod,
    chmodSync,
    copyFile,
    copyFileSync,
    link,
    linkSync,
    lstat,
    lstatSync,
    mkdir,
    mkdirSync,
    mkdtemp,
    mkdtempSync,
    readdir,
    readdirSync,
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
};
