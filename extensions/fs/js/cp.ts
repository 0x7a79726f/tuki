// fs.cp(), fs.cpSync() and fs.promises.cp(), following Node's lib/internal/fs/cp/cp.js.
// Node's synchronous variant checks paths in C++ and throws plain errors with a code.
// The same checks run here in JavaScript with the same error codes and messages.

import { primordials } from 'tuki:core/primordials';
import { internalModuleStat } from 'tuki:fs/ops';
import { getValidMode } from 'tuki:fs/helpers';
import * as api from 'tuki:fs/path_api';
import {
    codedError,
    systemError,
    validateBoolean,
    validateFunction,
    validateObject,
} from 'tuki:node/errors';
import { nativePath } from 'tuki:node/path-impl';
import types from 'node:util/types';

const {
    Error,
    TypeError,
    ArrayPrototypeFilter,
    Boolean,
    ObjectAssign,
    PromisePrototypeThen,
    StringPrototypeEndsWith,
    StringPrototypeSplit,
} = primordials;
const { dirname, isAbsolute, join, parse, resolve, sep } = nativePath;

// errno values Node attaches to these errors. They match on every supported platform.
const EEXIST = 17;
const EISDIR = 21;
const EINVAL = 22;
const ENOTDIR = 20;

export interface CpOptions {
    dereference: boolean;
    errorOnExist: boolean;
    filter: ((src: string, dest: string) => unknown) | undefined;
    force: boolean;
    preserveTimestamps: boolean;
    recursive: boolean;
    verbatimSymlinks: boolean;
    mode: number;
}

export function validateCpOptions(options: unknown): CpOptions {
    const result = {
        __proto__: null,
        dereference: false,
        errorOnExist: false,
        filter: undefined,
        force: true,
        preserveTimestamps: false,
        recursive: false,
        verbatimSymlinks: false,
    } as unknown as CpOptions;

    if (options === undefined) {
        result.mode = getValidMode(undefined, 0);
        return result;
    }

    validateObject(options, 'options');
    ObjectAssign(result, options);
    validateBoolean(result.dereference, 'options.dereference');
    validateBoolean(result.errorOnExist, 'options.errorOnExist');
    validateBoolean(result.force, 'options.force');
    validateBoolean(result.preserveTimestamps, 'options.preserveTimestamps');
    validateBoolean(result.recursive, 'options.recursive');
    validateBoolean(result.verbatimSymlinks, 'options.verbatimSymlinks');
    result.mode = getValidMode(result.mode, 0);

    if (result.dereference && result.verbatimSymlinks) {
        throw codedError(
            TypeError,
            'ERR_INCOMPATIBLE_OPTION_PAIR',
            'Option "dereference" cannot be used in combination with option "verbatimSymlinks"',
        );
    }
    if (result.filter !== undefined) {
        validateFunction(result.filter, 'options.filter');
    }

    return result;
}

type CpErrorCode =
    | 'ERR_FS_CP_DIR_TO_NON_DIR'
    | 'ERR_FS_CP_EEXIST'
    | 'ERR_FS_CP_EINVAL'
    | 'ERR_FS_CP_FIFO_PIPE'
    | 'ERR_FS_CP_NON_DIR_TO_DIR'
    | 'ERR_FS_CP_SOCKET'
    | 'ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY'
    | 'ERR_FS_CP_UNKNOWN'
    | 'ERR_FS_EISDIR';

const errnoNames = {
    __proto__: null,
    [EEXIST]: 'EEXIST',
    [EISDIR]: 'EISDIR',
    [EINVAL]: 'EINVAL',
    [ENOTDIR]: 'ENOTDIR',
};

// The asynchronous implementation reports SystemErrors like Node's cp.js.
function cpError(key: CpErrorCode, message: string, path: string, errno = EINVAL) {
    return systemError(key, {
        message,
        path,
        syscall: 'cp',
        errno,
        code: errnoNames[errno],
    });
}

// The synchronous implementation reports Node's C++ errors, which carry only a code.
function syncError(key: CpErrorCode, message: string) {
    return codedError(Error, key, message);
}

function areIdentical(srcStat, destStat): boolean {
    return Boolean(
        destStat.ino &&
        destStat.dev &&
        destStat.ino === srcStat.ino &&
        destStat.dev === srcStat.dev,
    );
}

function normalizePathToArray(path: string): string[] {
    return ArrayPrototypeFilter(StringPrototypeSplit(resolve(path), sep), Boolean);
}

// True when dest is src or inside it, by comparing path components only.
function isSrcSubdir(src: string, dest: string): boolean {
    const srcParts = normalizePathToArray(src);
    const destParts = normalizePathToArray(dest);

    for (let index = 0; index < srcParts.length; index++) {
        if (destParts[index] !== srcParts[index]) return false;
    }
    return true;
}

function symlinkType(src: string): 'dir' | 'file' {
    return internalModuleStat(src) === 1 ? 'dir' : 'file';
}

export async function cpAsync(src: string, dest: string, options: CpOptions): Promise<void> {
    const checked = await checkPaths(src, dest, options);
    if (checked.skipped) return;

    await checkParentPaths(src, checked.srcStat, dest);
    await checkParentDir(checked.destStat, src, dest, options);
}

async function checkPaths(src: string, dest: string, options: CpOptions) {
    if (options.filter && !(await options.filter(src, dest))) {
        return { __proto__: null, skipped: true, srcStat: undefined, destStat: undefined };
    }

    const statFunction = options.dereference ? api.statAsync : api.lstatAsync;
    // Start both stats before waiting, as Node does.
    const srcPromise = statFunction(src, { bigint: true });
    const destPromise = PromisePrototypeThen(
        statFunction(dest, { bigint: true }),
        undefined,
        (error) => {
            if (error.code === 'ENOENT') return null;
            throw error;
        },
    );
    // Observe the destination result so a source failure cannot leave it unhandled.
    PromisePrototypeThen(destPromise, undefined, () => {});
    const srcStat = await srcPromise;
    const destStat = await destPromise;

    if (destStat) {
        if (areIdentical(srcStat, destStat)) {
            throw cpError('ERR_FS_CP_EINVAL', 'src and dest cannot be the same', dest);
        }
        if (srcStat.isDirectory() && !destStat.isDirectory()) {
            throw cpError(
                'ERR_FS_CP_DIR_TO_NON_DIR',
                `cannot overwrite non-directory ${dest} with directory ${src}`,
                dest,
                EISDIR,
            );
        }
        if (!srcStat.isDirectory() && destStat.isDirectory()) {
            throw cpError(
                'ERR_FS_CP_NON_DIR_TO_DIR',
                `cannot overwrite directory ${dest} with non-directory ${src}`,
                dest,
                ENOTDIR,
            );
        }
    }

    if (srcStat.isDirectory() && isSrcSubdir(src, dest)) {
        throw cpError(
            'ERR_FS_CP_EINVAL',
            `cannot copy ${src} to a subdirectory of self ${dest}`,
            dest,
        );
    }

    return { __proto__: null, skipped: false, srcStat, destStat };
}

// Walk up from dest's parent and fail if any ancestor is src itself.
async function checkParentPaths(src: string, srcStat, dest: string): Promise<void> {
    const srcParent = resolve(dirname(src));
    const destParent = resolve(dirname(dest));
    if (destParent === srcParent || destParent === parse(destParent).root) return;

    let destStat;
    try {
        destStat = await api.statAsync(destParent, { bigint: true });
    } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
    }
    if (areIdentical(srcStat, destStat)) {
        throw cpError(
            'ERR_FS_CP_EINVAL',
            `cannot copy ${src} to a subdirectory of self ${dest}`,
            dest,
        );
    }

    return checkParentPaths(src, srcStat, destParent);
}

async function checkParentDir(destStat, src: string, dest: string, options: CpOptions) {
    const destParent = dirname(dest);
    let exists = true;
    try {
        await api.statAsync(destParent, undefined);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        exists = false;
    }
    if (!exists) await api.mkdirAsync(destParent, { recursive: true });

    return copyEntry(destStat, src, dest, options);
}

async function copyEntry(destStat, src: string, dest: string, options: CpOptions) {
    const srcStat = await (options.dereference ? api.statAsync : api.lstatAsync)(src, undefined);

    if (srcStat.isDirectory() && options.recursive) {
        return copyDirectoryEntry(srcStat, destStat, src, dest, options);
    }
    if (srcStat.isDirectory()) {
        throw cpError('ERR_FS_EISDIR', `${src} is a directory (not copied)`, src, EISDIR);
    }
    if (srcStat.isFile() || srcStat.isCharacterDevice() || srcStat.isBlockDevice()) {
        return copyFileEntry(srcStat, destStat, src, dest, options);
    }
    if (srcStat.isSymbolicLink()) {
        return copyLinkEntry(destStat, src, dest, options);
    }
    if (srcStat.isSocket()) {
        throw cpError('ERR_FS_CP_SOCKET', `cannot copy a socket file: ${dest}`, dest);
    }
    if (srcStat.isFIFO()) {
        throw cpError('ERR_FS_CP_FIFO_PIPE', `cannot copy a FIFO pipe: ${dest}`, dest);
    }
    throw cpError('ERR_FS_CP_UNKNOWN', `cannot copy an unknown file type: ${dest}`, dest);
}

async function copyFileEntry(srcStat, destStat, src: string, dest: string, options) {
    if (destStat) {
        if (options.force) {
            await api.unlinkAsync(dest);
        } else if (options.errorOnExist) {
            throw cpError('ERR_FS_CP_EEXIST', `${dest} already exists`, dest, EEXIST);
        } else {
            return;
        }
    }

    await api.copyFileAsync(src, dest, options.mode);
    if (options.preserveTimestamps) {
        // A read-only copy must become writable before its times can change.
        if ((srcStat.mode & 0o200) === 0) await api.chmodAsync(dest, srcStat.mode | 0o200);
        await copyTimes(src, dest);
    }
    await api.chmodAsync(dest, srcStat.mode);
}

// The first stat's atime is unreliable because reading the source updates it.
async function copyTimes(src: string, dest: string) {
    const updated = await api.statAsync(src, undefined);
    await api.utimesAsync(dest, updated.atime, updated.mtime);
}

async function copyDirectoryEntry(srcStat, destStat, src: string, dest: string, options) {
    if (!destStat) {
        await api.mkdirAsync(dest, undefined);
    } else if (options.errorOnExist && !options.force) {
        throw cpError('ERR_FS_CP_EEXIST', `${dest} already exists`, dest, EEXIST);
    }

    const names = await api.readdirPromise(src, undefined);
    for (let index = 0; index < names.length; index++) {
        const srcItem = join(src, names[index]);
        const destItem = join(dest, names[index]);
        const checked = await checkPaths(srcItem, destItem, options);
        if (!checked.skipped) await copyEntry(checked.destStat, srcItem, destItem, options);
    }

    if (options.preserveTimestamps) await copyTimes(src, dest);
    if (!destStat) await api.chmodAsync(dest, srcStat.mode);
}

async function copyLinkEntry(destStat, src: string, dest: string, options: CpOptions) {
    let resolvedSrc = await api.readlinkAsync(src, undefined);
    if (!options.verbatimSymlinks && !isAbsolute(resolvedSrc)) {
        resolvedSrc = resolve(dirname(src), resolvedSrc);
    }
    const type = symlinkType(src);
    if (!destStat) return api.symlinkAsync(resolvedSrc, dest, type);

    let resolvedDest;
    try {
        resolvedDest = await api.readlinkAsync(dest, undefined);
    } catch (error) {
        // An existing regular file or directory cannot be read as a link.
        if (error.code === 'EINVAL' || error.code === 'UNKNOWN') {
            return api.symlinkAsync(resolvedSrc, dest, type);
        }
        throw error;
    }
    if (!isAbsolute(resolvedDest)) resolvedDest = resolve(dirname(dest), resolvedDest);

    if (type === 'dir' && isSrcSubdir(resolvedSrc, resolvedDest)) {
        throw cpError(
            'ERR_FS_CP_EINVAL',
            `cannot copy ${resolvedSrc} to a subdirectory of self ${resolvedDest}`,
            dest,
        );
    }
    // Replacing dest would delete src's contents when src is inside dest.
    const srcStat = await api.statAsync(src, undefined);
    if (srcStat.isDirectory() && isSrcSubdir(resolvedDest, resolvedSrc)) {
        throw cpError(
            'ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY',
            `cannot overwrite ${resolvedDest} with ${resolvedSrc}`,
            dest,
        );
    }

    await api.unlinkAsync(dest);
    return api.symlinkAsync(resolvedSrc, dest, type);
}

export function cpSync(src: string, dest: string, options: CpOptions): void {
    if (!runSyncFilter(options, src, dest)) return;

    checkPathsSync(src, dest, options);
    copyEntrySync(src, dest, options);
}

function runSyncFilter(options: CpOptions, src: string, dest: string): boolean {
    if (!options.filter) return true;

    const result = options.filter(src, dest);
    if (types.isPromise(result)) {
        throw codedError(
            TypeError,
            'ERR_INVALID_RETURN_VALUE',
            'Expected boolean to be returned from the "filter" function, but got an instance of Promise.',
        );
    }

    return Boolean(result);
}

function checkPathsSync(src: string, dest: string, options: CpOptions): void {
    const statFunction = options.dereference ? api.statSync : api.lstatSync;
    const srcStat = statFunction(src, { bigint: true, throwIfNoEntry: true });
    const destStat = statFunction(dest, { bigint: true, throwIfNoEntry: false });
    const srcIsDirectory = srcStat.isDirectory();
    let srcText = src;

    if (destStat) {
        if (areIdentical(srcStat, destStat)) {
            throw syncError('ERR_FS_CP_EINVAL', `src and dest cannot be the same ${dest}`);
        }
        if (srcIsDirectory && !destStat.isDirectory()) {
            throw syncError(
                'ERR_FS_CP_DIR_TO_NON_DIR',
                `Cannot overwrite non-directory ${dest} with directory ${src}`,
            );
        }
        if (!srcIsDirectory && destStat.isDirectory()) {
            throw syncError(
                'ERR_FS_CP_NON_DIR_TO_DIR',
                `Cannot overwrite directory ${dest} with non-directory ${src}`,
            );
        }
    }

    if (!StringPrototypeEndsWith(srcText, sep)) srcText += sep;
    if (srcIsDirectory && isSrcSubdir(src, dest)) {
        throw syncError(
            'ERR_FS_CP_EINVAL',
            `Cannot copy ${srcText} to a subdirectory of self ${dest}`,
        );
    }
    checkParentPathsSync(src, srcText, srcStat, dest);

    if (srcIsDirectory && !options.recursive) {
        throw syncError(
            'ERR_FS_EISDIR',
            `Recursive option not enabled, cannot copy a directory: ${srcText}`,
        );
    }
    if (srcStat.isSocket()) {
        throw syncError('ERR_FS_CP_SOCKET', `Cannot copy a socket file: ${dest}`);
    }
    if (srcStat.isFIFO()) {
        throw syncError('ERR_FS_CP_FIFO_PIPE', `Cannot copy a FIFO pipe: ${dest}`);
    }

    const destParent = dirname(dest);
    if (!api.existsSync(destParent)) api.mkdirSync(destParent, { recursive: true });
}

function checkParentPathsSync(src: string, srcText: string, srcStat, dest: string): void {
    const srcParent = resolve(dirname(src));
    let destParent = resolve(dirname(dest));

    while (destParent !== srcParent && destParent !== parse(destParent).root) {
        const destStat = api.statSync(destParent, { bigint: true, throwIfNoEntry: false });
        if (!destStat) return;
        if (areIdentical(srcStat, destStat)) {
            throw syncError(
                'ERR_FS_CP_EINVAL',
                `Cannot copy ${srcText} to a subdirectory of self ${dest}`,
            );
        }
        destParent = dirname(destParent);
    }
}

function copyEntrySync(src: string, dest: string, options: CpOptions): void {
    const statFunction = options.dereference ? api.statSync : api.lstatSync;
    const srcStat = statFunction(src, undefined);
    const destStat = statFunction(dest, { bigint: true, throwIfNoEntry: false });

    if (srcStat.isDirectory() && options.recursive) {
        copyDirectorySync(srcStat, destStat, src, dest, options);
    } else if (srcStat.isFile() || srcStat.isCharacterDevice() || srcStat.isBlockDevice()) {
        copyFileSync(srcStat, destStat, src, dest, options);
    } else if (srcStat.isSymbolicLink()) {
        copyLinkSync(destStat, src, dest, options);
    } else if (srcStat.isDirectory()) {
        throw syncError(
            'ERR_FS_EISDIR',
            `Recursive option not enabled, cannot copy a directory: ${src}`,
        );
    } else if (srcStat.isSocket()) {
        throw syncError('ERR_FS_CP_SOCKET', `Cannot copy a socket file: ${dest}`);
    } else if (srcStat.isFIFO()) {
        throw syncError('ERR_FS_CP_FIFO_PIPE', `Cannot copy a FIFO pipe: ${dest}`);
    } else {
        throw syncError('ERR_FS_CP_UNKNOWN', `Cannot copy an unknown file type: ${dest}`);
    }
}

function copyFileSync(srcStat, destStat, src: string, dest: string, options: CpOptions): void {
    if (destStat) {
        if (options.force) {
            api.unlinkSync(dest);
        } else if (options.errorOnExist) {
            throw syncError(
                'ERR_FS_CP_EEXIST',
                `[ERR_FS_CP_EEXIST]: Target already exists: cp returned EEXIST ` +
                    `(${dest} already exists)`,
            );
        } else {
            return;
        }
    }

    api.copyFileSync(src, dest, options.mode);
    if (options.preserveTimestamps) {
        if ((srcStat.mode & 0o200) === 0) api.chmodSync(dest, srcStat.mode | 0o200);
        copyTimesSync(src, dest);
    }
    api.chmodSync(dest, srcStat.mode);
}

function copyTimesSync(src: string, dest: string): void {
    const updated = api.statSync(src, undefined);
    api.utimesSync(dest, updated.atime, updated.mtime);
}

function copyDirectorySync(srcStat, destStat, src: string, dest: string, options): void {
    if (!destStat) {
        api.mkdirSync(dest, undefined);
    } else if (options.errorOnExist && !options.force) {
        throw syncError(
            'ERR_FS_CP_EEXIST',
            `[ERR_FS_CP_EEXIST]: Target already exists: cp returned EEXIST ` +
                `(${dest} already exists)`,
        );
    }

    try {
        const names = api.readdirSync(src, undefined);
        for (let index = 0; index < names.length; index++) {
            const srcItem = join(src, names[index]);
            const destItem = join(dest, names[index]);
            if (runSyncFilter(options, srcItem, destItem)) {
                copyEntrySync(srcItem, destItem, options);
            }
        }
    } finally {
        if (options.preserveTimestamps) copyTimesSync(src, dest);
        if (!destStat) api.chmodSync(dest, srcStat.mode);
    }
}

function copyLinkSync(destStat, src: string, dest: string, options: CpOptions): void {
    let resolvedSrc = api.readlinkSync(src, undefined);
    if (!options.verbatimSymlinks && !isAbsolute(resolvedSrc)) {
        resolvedSrc = resolve(dirname(src), resolvedSrc);
    }
    const type = symlinkType(src);
    if (!destStat) {
        api.symlinkSync(resolvedSrc, dest, type);
        return;
    }

    let resolvedDest;
    try {
        resolvedDest = api.readlinkSync(dest, undefined);
    } catch (error) {
        if (error.code === 'EINVAL' || error.code === 'UNKNOWN') {
            api.symlinkSync(resolvedSrc, dest, type);
            return;
        }
        throw error;
    }
    if (!isAbsolute(resolvedDest)) resolvedDest = resolve(dirname(dest), resolvedDest);

    if (type === 'dir' && isSrcSubdir(resolvedSrc, resolvedDest)) {
        throw syncError(
            'ERR_FS_CP_EINVAL',
            `cannot copy ${resolvedSrc} to a subdirectory of self ${resolvedDest}`,
        );
    }
    if (api.statSync(dest, undefined).isDirectory() && isSrcSubdir(resolvedDest, resolvedSrc)) {
        throw syncError(
            'ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY',
            `cannot overwrite ${resolvedDest} with ${resolvedSrc}`,
        );
    }

    api.unlinkSync(dest);
    api.symlinkSync(resolvedSrc, dest, type);
}
