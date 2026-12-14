import { FileHandle } from 'tuki:fs/file_handle';
import { openAsync } from 'tuki:fs/fd_api';
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType } from 'tuki:node/errors';

export async function open(path, flags = 'r', mode = 0o666) {
    return new FileHandle(await openAsync(path, flags, mode));
}
import { constants } from 'tuki:fs/helpers';
import * as api from 'tuki:fs/path_api';
import { Glob } from 'tuki:fs/glob';
import { opendirPromise as opendir } from 'tuki:fs/dir';
import { watchPromise as watch } from 'tuki:fs/watchers';

export async function* glob(pattern, options?) {
    yield* new Glob(pattern, options).glob();
}

// Async functions turn validation errors into rejections, as in Node.

export async function access(path, mode = constants.F_OK) {
    return api.accessAsync(path, mode);
}

export async function appendFile(path, data, options) {
    if (typeof path === 'number') throw invalidArgType('path', 'a path or FileHandle', path);
    return primordials.FunctionPrototypeSymbolHasInstance(FileHandle, path)
        ? path.appendFile(data, options)
        : api.appendFileAsync(path, data, options);
}

export async function chmod(path, mode) {
    return api.chmodAsync(path, mode);
}

export async function chown(path, uid, gid) {
    return api.chownAsync(path, uid, gid);
}

export async function lchown(path, uid, gid) {
    return api.lchownAsync(path, uid, gid);
}

// Unlike the callback API, Node always exposes the promise version.
export async function lchmod(path, mode) {
    if (!api.hasLchmod) {
        throw codedError(
            primordials.Error,
            'ERR_METHOD_NOT_IMPLEMENTED',
            'The lchmod() method is not implemented',
        );
    }

    return api.lchmodAsync(path, mode);
}

export async function utimes(path, atime, mtime) {
    return api.utimesAsync(path, atime, mtime);
}

export async function lutimes(path, atime, mtime) {
    return api.lutimesAsync(path, atime, mtime);
}

export async function cp(src, dest, options) {
    return api.cpAsync(src, dest, options);
}

export async function copyFile(src, dest, mode) {
    return api.copyFileAsync(src, dest, mode);
}

export async function link(existingPath, newPath) {
    return api.linkAsync(existingPath, newPath);
}

export async function lstat(path, options = { bigint: false }) {
    return api.lstatAsync(path, options);
}

export async function mkdir(path, options) {
    return api.mkdirAsync(path, options);
}

export async function mkdtemp(prefix, options) {
    return api.mkdtempAsync(prefix, options);
}

export async function readdir(path, options) {
    return api.readdirPromise(path, options);
}

export async function readFile(path, options) {
    if (typeof path === 'number') throw invalidArgType('path', 'a path or FileHandle', path);
    return primordials.FunctionPrototypeSymbolHasInstance(FileHandle, path)
        ? path.readFile(options)
        : api.readFileAsync(path, options);
}

export async function readlink(path, options) {
    return api.readlinkAsync(path, options);
}

export async function realpath(path, options) {
    return api.realpathAsync(path, options, true);
}

export async function rename(oldPath, newPath) {
    return api.renameAsync(oldPath, newPath);
}

export async function rm(path, options) {
    return api.rmAsync(path, options);
}

export async function rmdir(path, options) {
    return api.rmdirAsync(path, options);
}

export async function stat(path, options = { bigint: false }) {
    return api.statAsync(path, options);
}

export async function symlink(target, path, type) {
    return api.symlinkAsync(target, path, type);
}

export async function truncate(path, len = 0) {
    return api.truncateAsync(path, len, false);
}

export async function unlink(path) {
    return api.unlinkAsync(path);
}

export async function writeFile(path, data, options) {
    if (typeof path === 'number') throw invalidArgType('path', 'a path or FileHandle', path);
    return primordials.FunctionPrototypeSymbolHasInstance(FileHandle, path)
        ? path.writeFile(data, options)
        : api.writeFileAsync(path, data, options);
}

export { constants, opendir, watch };

export default {
    open,
    glob,
    access,
    copyFile,
    cp,
    rename,
    truncate,
    rm,
    rmdir,
    mkdir,
    opendir,
    watch,
    readdir,
    readlink,
    symlink,
    lstat,
    stat,
    link,
    unlink,
    chmod,
    lchmod,
    lchown,
    chown,
    utimes,
    lutimes,
    realpath,
    mkdtemp,
    writeFile,
    appendFile,
    readFile,
    constants,
};
