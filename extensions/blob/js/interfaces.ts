// Blob and File from the File API: https://w3c.github.io/FileAPI/
//
// Blob contents are immutable native data behind an opaque handle. Constructors and slice()
// pass the handle around without copying the bytes. Argument conversion loads the Web IDL
// conversions on first use, before reading any argument.
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import {
    blobBytes,
    blobCreate,
    blobMarkSerializable,
    blobRegisterSerializable,
    blobSize,
    blobSlice,
    blobStream,
    blobText,
} from 'tuki:blob/ops';
import type { BlobHandle } from 'tuki:blob/ops';
import { TextDecoder, decodeWith } from 'tuki:encoding/mod';
import {
    createNativeReadableStream,
    createTransformStream,
    enqueue,
    pipeThroughTransform,
} from 'tuki:streams/private';
import type { ReadableStream } from 'tuki:streams/private';
import { defineInterface, requiredArguments } from 'tuki:webidl/interfaces';

type Conversions = typeof import('tuki:webidl/conversions');

const {
    DateNow,
    MathMax,
    MathMin,
    PromiseReject,
    PromiseResolve,
    StringPrototypeCharCodeAt,
    StringPrototypeToLowerCase,
    TypeError,
    TypedArrayBuffer,
    Uint8Array,
} = primordials;

// The size is kept in the record so that the size getter does not cross into Rust.
interface BlobRecord {
    handle: BlobHandle;
    size: number;
    type: string;
}

interface FileRecord {
    name: string;
    lastModified: number;
}

interface BlobPropertyBag {
    endings: 'transparent' | 'native';
    type: string;
}

interface FilePropertyBag extends BlobPropertyBag {
    lastModified?: number;
}

interface BlobConversions {
    convert: Conversions;
    toBlobParts: (value: unknown, context: string) => unknown[];
    toBlobPropertyBag: (value: unknown, context: string) => BlobPropertyBag;
    toFilePropertyBag: (value: unknown, context: string) => FilePropertyBag;
}

const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
let blobConversions: BlobConversions | undefined;

function conversions(): BlobConversions {
    blobConversions ??= createConversions(loadConversions());

    return blobConversions;
}

function createConversions(convert: Conversions): BlobConversions {
    // https://w3c.github.io/FileAPI/#typedefdef-blobpart
    // (BufferSource or Blob or USVString). Buffer sources are kept and copied later, after
    // the options are converted, as processing the blob parts requires.
    const toBlobPart = (value: unknown, context: string): unknown => {
        const record = blobRecordOf(value);

        if (record !== undefined) {
            return record.handle;
        }

        if (convert.isBufferSource(value)) {
            return convert.toBufferSource(value, context);
        }

        return convert.toUSVString(value, context);
    };
    const toBlobPropertyBag = convert.createDictionaryConverter<BlobPropertyBag>(
        'BlobPropertyBag',
        [
            {
                key: 'endings',
                converter: (value, context) =>
                    convert.toEnum(value, ['transparent', 'native'], 'EndingType', context),
                defaultValue: 'transparent',
            },
            { key: 'type', converter: convert.toDOMString, defaultValue: '' },
        ],
    );
    const toFilePropertyBag = convert.createDictionaryConverter<FilePropertyBag>(
        'FilePropertyBag',
        [{ key: 'lastModified', converter: convert.toLongLong }],
        toBlobPropertyBag,
    );

    return {
        convert,
        toBlobParts: (value, context) => convert.toSequence(value, toBlobPart, context),
        toBlobPropertyBag,
        toFilePropertyBag,
    };
}

// Copies of serializable objects use the same immutable contents. Records never leave the
// runtime, so no bytes are copied. The identifier is registered on first use.
let serializableIdentifier: number | undefined;

function markSerializable(object: object): void {
    serializableIdentifier ??= blobRegisterSerializable(deserializeBlob);
    blobMarkSerializable(object, serializableIdentifier);
}

function deserializeBlob(original: Blob): Blob {
    const record = blobRecord(original);
    const file = fileRecordOf(original);

    if (file !== undefined) {
        return createFile(record.handle, record.size, record.type, file.name, file.lastModified);
    }

    return createBlob(record.handle, record.size, record.type);
}

// https://w3c.github.io/FileAPI/#dom-blob-type
// A type that contains characters outside U+0020 to U+007E becomes the empty string.
// Otherwise it is lowercased, which for these characters is ASCII lowercase.
export function normalizeType(type: string): string {
    for (let index = 0; index < type.length; index++) {
        const code = StringPrototypeCharCodeAt(type, index);

        if (code < 0x20 || code > 0x7e) {
            return '';
        }
    }

    return StringPrototypeToLowerCase(type);
}

// https://w3c.github.io/FileAPI/#process-blob-parts
function processBlobParts(convert: Conversions, parts: unknown[], endings: string): BlobHandle {
    const nativeParts: unknown[] = [];

    for (let index = 0; index < parts.length; index++) {
        const part = parts[index];

        nativeParts[index] =
            typeof part === 'string' || !convert.isBufferSource(part)
                ? part
                : convert.bufferSourceView(part as ArrayBufferView | ArrayBuffer);
    }

    return blobCreate(nativeParts, endings === 'native');
}

// The record of an object that the algorithms are constructing. Constructors adopt it
// instead of converting arguments. It is set only while createBlob() or createFile() runs
// an intrinsic constructor, so user code can never observe it.
let pendingBlob: BlobRecord | undefined;
let pendingFile: FileRecord | undefined;

export let blobRecord: (value: unknown) => BlobRecord;
export let blobRecordOf: (value: unknown) => BlobRecord | undefined;
export let fileRecord: (value: unknown) => FileRecord;
export let fileRecordOf: (value: unknown) => FileRecord | undefined;

function receiverError(interfaceName: string): TypeError {
    return new TypeError(`Illegal invocation: the receiver is not a ${interfaceName}`);
}

export class Blob {
    #state: BlobRecord;

    constructor(blobParts: unknown = undefined, options: unknown = undefined) {
        if (pendingBlob !== undefined) {
            this.#state = pendingBlob;
            pendingBlob = undefined;
            markSerializable(this);

            return;
        }

        const { convert, toBlobParts, toBlobPropertyBag } = conversions();
        const context = "Failed to construct 'Blob'";
        const parts =
            blobParts === undefined ? [] : toBlobParts(blobParts, `${context}: blobParts`);
        const bag = toBlobPropertyBag(options, `${context}: options`);
        const handle = processBlobParts(convert, parts, bag.endings);

        this.#state = {
            handle,
            size: blobSize(handle),
            type: normalizeType(bag.type),
        };
        markSerializable(this);
    }

    static {
        blobRecordOf = (value) =>
            typeof value === 'object' && value !== null && #state in value
                ? (value as Blob).#state
                : undefined;
        blobRecord = (value) => {
            const record = blobRecordOf(value);

            if (record === undefined) {
                throw receiverError('Blob');
            }

            return record;
        };
    }

    get size(): number {
        return blobRecord(this).size;
    }

    get type(): string {
        return blobRecord(this).type;
    }

    // https://w3c.github.io/FileAPI/#dfn-slice
    slice(start: unknown = undefined, end: unknown = undefined, contentType: unknown = undefined) {
        const record = blobRecord(this);
        const { convert } = conversions();
        const context = "Failed to execute 'slice' on 'Blob'";
        const size = record.size;
        let relativeStart = 0;
        let relativeEnd = size;
        let relativeContentType = '';

        if (start !== undefined) {
            const value = convert.toLongLong(start, `${context}: start`, convert.CLAMP);

            relativeStart = value < 0 ? MathMax(size + value, 0) : MathMin(value, size);
        }

        if (end !== undefined) {
            const value = convert.toLongLong(end, `${context}: end`, convert.CLAMP);

            relativeEnd = value < 0 ? MathMax(size + value, 0) : MathMin(value, size);
        }

        if (contentType !== undefined) {
            relativeContentType = normalizeType(
                convert.toDOMString(contentType, `${context}: contentType`),
            );
        }

        const span = MathMax(relativeEnd - relativeStart, 0);
        const handle = blobSlice(record.handle, relativeStart, relativeStart + span);

        return createBlob(handle, span, relativeContentType);
    }

    stream(): ReadableStream {
        return createNativeReadableStream(blobStream(blobRecord(this).handle));
    }

    // https://w3c.github.io/FileAPI/#dom-blob-textstream
    // Always UTF-8, whatever charset the type names.
    textStream(): ReadableStream {
        const stream = createNativeReadableStream(blobStream(blobRecord(this).handle));
        const decoder = new TextDecoder();
        const decoded = createTransformStream(
            (chunk, controller) => {
                const text = decodeWith(decoder, chunk as Uint8Array, true);

                if (text.length > 0) {
                    enqueue(controller, text);
                }
            },
            (controller) => {
                const text = decodeWith(decoder, new Uint8Array(0), false);

                if (text.length > 0) {
                    enqueue(controller, text);
                }
            },
        );

        return pipeThroughTransform(stream, decoded);
    }

    text(): Promise<string> {
        try {
            return PromiseResolve(blobText(blobRecord(this).handle));
        } catch (error) {
            return PromiseReject(error);
        }
    }

    arrayBuffer(): Promise<ArrayBuffer> {
        try {
            return PromiseResolve(TypedArrayBuffer(blobBytes(blobRecord(this).handle)));
        } catch (error) {
            return PromiseReject(error);
        }
    }

    bytes(): Promise<Uint8Array> {
        try {
            return PromiseResolve(blobBytes(blobRecord(this).handle));
        } catch (error) {
            return PromiseReject(error);
        }
    }
}

export class File extends Blob {
    #file: FileRecord;

    constructor(fileBits: unknown, fileName: unknown, options: unknown = undefined) {
        if (pendingFile !== undefined) {
            const file = pendingFile;

            pendingFile = undefined;
            super();
            this.#file = file;

            return;
        }

        requiredArguments(arguments.length, 2, "Failed to construct 'File'");

        const { convert, toBlobParts, toFilePropertyBag } = conversions();
        const context = "Failed to construct 'File'";
        const parts = toBlobParts(fileBits, `${context}: fileBits`);
        const name = convert.toUSVString(fileName, `${context}: fileName`);
        const bag = toFilePropertyBag(options, `${context}: options`);
        const handle = processBlobParts(convert, parts, bag.endings);

        pendingBlob = {
            handle,
            size: blobSize(handle),
            type: normalizeType(bag.type),
        };
        super();
        this.#file = {
            name,
            lastModified: bag.lastModified ?? DateNow(),
        };
    }

    static {
        fileRecordOf = (value) =>
            typeof value === 'object' && value !== null && #file in value
                ? (value as File).#file
                : undefined;
        fileRecord = (value) => {
            const record = fileRecordOf(value);

            if (record === undefined) {
                throw receiverError('File');
            }

            return record;
        };
    }

    get name(): string {
        return fileRecord(this).name;
    }

    get lastModified(): number {
        return fileRecord(this).lastModified;
    }
}

/** A Blob over existing contents. */
export function createBlob(handle: BlobHandle, size: number, type: string): Blob {
    pendingBlob = { handle, size, type };

    try {
        return new Blob();
    } finally {
        pendingBlob = undefined;
    }
}

/** A File over existing contents. */
export function createFile(
    handle: BlobHandle,
    size: number,
    type: string,
    name: string,
    lastModified: number,
): File {
    pendingBlob = { handle, size, type };
    pendingFile = { name, lastModified };

    try {
        return new File(undefined, undefined);
    } finally {
        pendingBlob = undefined;
        pendingFile = undefined;
    }
}

defineInterface(Blob.prototype, 'Blob', [
    'size',
    'type',
    'slice',
    'stream',
    'text',
    'arrayBuffer',
    'textStream',
    'bytes',
]);
defineInterface(File.prototype, 'File', ['name', 'lastModified']);
