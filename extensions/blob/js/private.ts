// Blob algorithms for trusted extensions, such as Fetch bodies and FormData.
//
// Only extensions that the blob extension grants can import this module.
import { primordials } from 'tuki:core/primordials';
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
    normalizeType,
} from 'tuki:blob/interfaces';

const { DateNow } = primordials;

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
 * A Blob over strings, which are encoded as UTF-8, `Uint8Array` copies, and the contents of
 * other Blobs, which are shared without copying.
 */
export function createBlobFromParts(parts: (string | Uint8Array | Blob)[], type: string): Blob {
    const nativeParts: unknown[] = [];

    for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        const record = blobRecordOf(part);

        nativeParts[index] = record === undefined ? part : record.handle;
    }

    const handle = blobCreate(nativeParts, false);

    return createBlob(handle, blobSize(handle), type);
}

/** A Blob with the contents of `blob` and another type, without copying. */
export function retypeBlob(blob: Blob, type: string): Blob {
    const record = blobRecord(blob);

    return createBlob(record.handle, record.size, type);
}

/** A File over a native handle, with a type that has not been normalized yet. */
export function createFileFromHandle(
    handle: BlobHandle,
    type: string,
    name: string,
): File {
    return createFile(handle, blobSize(handle), normalizeType(type), name, DateNow());
}

/**
 * A File with the contents and type of `blob` and a new name. A File keeps its modification
 * time. FormData uses this to turn Blob entries into File entries.
 */
export function createFileFromBlob(blob: Blob, name: string): File {
    const record = blobRecord(blob);
    const fileRecord = fileRecordOf(blob);
    const lastModified = fileRecord === undefined ? DateNow() : fileRecord.lastModified;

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
