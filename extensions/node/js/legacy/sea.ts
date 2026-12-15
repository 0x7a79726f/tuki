// Tuki does not build single executable applications, so the process is never one.
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType } from 'tuki:node/errors';

const { Error } = primordials;

function notInSea(): never {
    throw codedError(
        Error,
        'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION',
        'Operation cannot be invoked when not in a single-executable application',
    );
}

function validateKey(key: unknown): void {
    if (typeof key !== 'string') throw invalidArgType('key', 'of type string', key);
}

export function isSea(): boolean {
    return false;
}

export function getAsset(key: string, encoding?: string): never {
    validateKey(key);
    if (encoding !== undefined && typeof encoding !== 'string')
        throw invalidArgType('encoding', 'of type string', encoding);
    return notInSea();
}

export function getRawAsset(key: string): never {
    validateKey(key);
    return notInSea();
}

export function getAssetAsBlob(key: string, _options?: unknown): never {
    validateKey(key);
    return notInSea();
}

export function getAssetKeys(): never {
    return notInSea();
}

export default { isSea, getAsset, getRawAsset, getAssetAsBlob, getAssetKeys };
