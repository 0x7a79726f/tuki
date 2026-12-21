// The assets of a single executable application, which `tuki compile --asset` embeds.
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType } from 'tuki:node/errors';
import { Blob } from 'tuki:blob/interfaces';
import { TextDecoder } from 'tuki:encoding/mod';
import { seaAsset, seaAssetKeys, seaIsSea } from 'tuki:node/ops';

const {
    ArrayBufferDetached,
    ArrayBufferPrototypeSlice,
    Error,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
} = primordials;

// One copy per asset, owned by this realm. Like Node, every getRawAsset() call returns
// memory that the earlier calls share. Unlike Node, writes to it cannot reach the
// executable image, which the operating system maps read-only.
const rawAssets = new Map<string, ArrayBuffer>();
let sea: boolean | undefined;

function validateKey(key: unknown): asserts key is string {
    if (typeof key !== 'string') throw invalidArgType('key', 'of type string', key);
}

function requireSea(): void {
    if (!isSea()) {
        throw codedError(
            Error,
            'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION',
            'Operation cannot be invoked when not in a single-executable application',
        );
    }
}

export function isSea(): boolean {
    sea ??= seaIsSea();
    return sea;
}

export function getRawAsset(key: string): ArrayBuffer {
    validateKey(key);
    requireSea();

    let asset = MapPrototypeGet(rawAssets, key);

    // A transferred copy is detached. Give later callers a new one.
    if (asset === undefined || ArrayBufferDetached(asset)) {
        asset = seaAsset(key);

        if (asset === undefined) {
            throw codedError(
                Error,
                'ERR_SINGLE_EXECUTABLE_APPLICATION_ASSET_NOT_FOUND',
                `Cannot find asset ${key} for the single executable application`,
            );
        }

        MapPrototypeSet(rawAssets, key, asset);
    }

    return asset;
}

export function getAsset(key: string): ArrayBuffer;
export function getAsset(key: string, encoding: string): string;
export function getAsset(key: string, encoding?: string): ArrayBuffer | string {
    if (encoding !== undefined && typeof encoding !== 'string')
        throw invalidArgType('encoding', 'of type string', encoding);

    const asset = getRawAsset(key);

    if (encoding === undefined) return ArrayBufferPrototypeSlice(asset);

    return new TextDecoder(encoding).decode(asset);
}

export function getAssetAsBlob(key: string, options?: BlobPropertyBag): Blob {
    return new Blob([getRawAsset(key)], options);
}

export function getAssetKeys(): string[] {
    requireSea();
    return seaAssetKeys();
}

export default { isSea, getAsset, getRawAsset, getAssetAsBlob, getAssetKeys };
