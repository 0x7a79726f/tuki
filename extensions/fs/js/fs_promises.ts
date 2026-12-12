import { readFileAsync, writeFileAsync } from 'tuki:fs/ops';
import { primordials } from 'tuki:core/primordials';
import { readEncoding, readResult, writeData } from 'tuki:fs/helpers';

import { promiseOperation, constants } from 'tuki:fs/path_api';

const { PromisePrototypeThen, PromiseReject } = primordials;

export function readFile(path, options) {
    try {
        const encoding = readEncoding(options);

        return PromisePrototypeThen(readFileAsync(path), (bytes) => readResult(bytes, encoding));
    } catch (error) {
        return PromiseReject(error);
    }
}

export function writeFile(path, data, options) {
    try {
        return writeFileAsync(path, writeData(data, options));
    } catch (error) {
        return PromiseReject(error);
    }
}

export { constants };

export const access = promiseOperation('access');
export const appendFile = promiseOperation('appendFile');
export const chmod = promiseOperation('chmod');
export const copyFile = promiseOperation('copyfile');
export const link = promiseOperation('link');
export const lstat = promiseOperation('lstat');
export const mkdir = promiseOperation('mkdir');
export const mkdtemp = promiseOperation('mkdtemp');
export const readdir = promiseOperation('readdir');
export const readlink = promiseOperation('readlink');
export const realpath = promiseOperation('realpath');
export const rename = promiseOperation('rename');
export const rm = promiseOperation('rm');
export const rmdir = promiseOperation('rmdir');
export const stat = promiseOperation('stat');
export const symlink = promiseOperation('symlink');
export const truncate = promiseOperation('truncate');
export const unlink = promiseOperation('unlink');

export default {
    constants,
    readFile,
    writeFile,
    access,
    appendFile,
    chmod,
    copyFile,
    link,
    lstat,
    mkdir,
    mkdtemp,
    readdir,
    readlink,
    realpath,
    rename,
    rm,
    rmdir,
    stat,
    symlink,
    truncate,
    unlink,
};
