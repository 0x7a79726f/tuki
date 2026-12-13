// Blob algorithms for trusted extensions, such as Fetch bodies and FormData.
//
// Only extensions that the blob extension grants can import this module.
import { blobBytes, blobCreate, blobSize, blobStream, blobText } from 'tuki:blob/ops';
import type { BlobHandle } from 'tuki:blob/ops';
import {
    Blob,
    File,
    blobRecord,
    blobRecordOf,
    createBlob,
    createFile,
    fileRecordOf,
} from 'tuki:blob/interfaces';

export { Blob, File };
export type { BlobHandle };

export function isBlob(value: unknown): value is Blob {
    return blobRecordOf(value) !== undefined;
}

export function isFile(value: unknown): value is File {
    return fileRecordOf(value) !== undefined;
}

/** The native contents of a Blob. */
export function blobHandle(blob: Blob): BlobHandle {
    return blobRecord(blob).handle;
}

export function blobType(blob: Blob): string {
    return blobRecord(blob).type;
}

/** A Blob holding a copy of `bytes`. `type` must already be a valid blob type. */
export function createBlobFromBytes(bytes: Uint8Array, type: string): Blob {
    const handle = blobCreate([bytes], false);

    return createBlob(handle, blobSize(handle), type);
}

/**
 * A File with the contents and type of `blob`. FormData uses it to turn Blob entries into
 * File entries.
 */
export function createFileFromBlob(blob: Blob, name: string, lastModified: number): File {
    const record = blobRecord(blob);

    return createFile(record.handle, record.size, record.type, name, lastModified);
}

/** The native source handle that streams the contents of a Blob. */
export function blobSourceHandle(blob: Blob): unknown {
    return blobStream(blobRecord(blob).handle);
}

export function readBlobText(blob: Blob): string {
    return blobText(blobRecord(blob).handle);
}

export function readBlobBytes(blob: Blob): Uint8Array {
    return blobBytes(blobRecord(blob).handle);
}
