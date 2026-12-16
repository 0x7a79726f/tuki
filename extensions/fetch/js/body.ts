// Bodies of Request and Response objects: https://fetch.spec.whatwg.org/#bodies
//
// A body keeps the value it was created from and creates its ReadableStream only when the
// `body` getter, clone(), or a stream source needs one. Reading a body that has no stream
// converts the source directly, so `new Response("text").text()` never allocates a stream.
// The interfaces load this module on first use.
import { primordials } from 'tuki:core/primordials';
import {
    createBlobFromBytes,
    createBlobFromParts,
    createFileFromHandle,
    blobHandle,
    blobSourceHandle,
    blobType,
    isBlob as importedIsBlob,
    readBlobBytes,
    readBlobText,
    retypeBlob,
} from 'tuki:blob/private';
import type { Blob, File } from 'tuki:blob/private';
import { TextDecoder, decodeWith, encodeUtf8 } from 'tuki:encoding/mod';
import { multipartBoundary, multipartParse } from 'tuki:fetch/ops';
import { conversions as importedConversions } from 'tuki:fetch/headers';
import type { HeadersRecord } from 'tuki:fetch/headers';
import { essence, extractMimeType, serializeMimeType } from 'tuki:fetch/mime';
import {
    createFormData,
    formDataEntries,
    isFormData as importedIsFormData,
} from 'tuki:fetch/interfaces';
import type { FormData } from 'tuki:fetch/interfaces';
import {
    createBytesReadableStream,
    createNativeReadableStream,
    createReadableStreamFromIterable,
    createTransformStream,
    enqueue,
    isReadableStream as importedIsReadableStream,
    isReadableStreamDisturbed,
    isReadableStreamLocked,
    pipeThroughTransform,
    readAllBytes,
    teeReadableStream,
} from 'tuki:streams/private';
import type { ReadableStream } from 'tuki:streams/private';
import {
    isURLSearchParams as importedIsURLSearchParams,
    parseURLEncoded,
    serializeURLSearchParams,
} from 'tuki:url/private';

// LibJS looks up an imported binding on every read. Module-local copies keep the imports
// that run for every request cheap. The copied let exports are assigned while their own
// modules evaluate, before this module runs.
const conversions = importedConversions;
const isBlob = importedIsBlob;
const isFormData = importedIsFormData;
const isReadableStream = importedIsReadableStream;
const isURLSearchParams = importedIsURLSearchParams;

const {
    ArrayBufferByteLength,
    ArrayBufferIsView,
    JSONParse,
    MapPrototypeGet,
    MapPrototypeHas,
    PromiseReject,
    PromiseResolve,
    PromiseWithResolvers,
    ReflectApply,
    StringPrototypeCharCodeAt,
    StringPrototypeSlice,
    SymbolAsyncIterator,
    TypeError,
    TypedArrayBuffer,
    TypedArrayByteLength,
    TypedArrayByteOffset,
    TypedArrayTag,
    Uint8Array,
} = primordials;

export interface BodyRecord {
    // https://fetch.spec.whatwg.org/#concept-body-stream, created on first use.
    stream: ReadableStream | null;
    // https://fetch.spec.whatwg.org/#concept-body-source. Strings are kept unencoded. A
    // Uint8Array is a private copy. A null source means the body came from a ReadableStream.
    source: string | Uint8Array | Blob | null;
    // Whether reading may return the Uint8Array source itself. Clones share the source, so
    // both stop owning it.
    owned: boolean;
    // Whether the body was read before it had a stream. Once the stream exists, the stream
    // records this.
    disturbed: boolean;
}

export interface ExtractedBody {
    body: BodyRecord;
    type: string | null;
}

export type ConsumeKind = 'arrayBuffer' | 'blob' | 'bytes' | 'formData' | 'json' | 'text';

/**
 * Convert a BodyInit, `(ReadableStream or Blob or BufferSource or FormData or
 * URLSearchParams or USVString)`. Platform objects are returned as they are.
 */
export function toBodyInit(value: unknown, context: string): unknown {
    const convert = conversions();

    // Primitive bodies select USVString directly. Probing ArrayBuffer getters
    // on text would allocate caught exceptions for every ordinary Response.
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
        return convert.toUSVString(value, context);
    }

    // Views are the most common binary body. A view has none of the internal slots of the
    // other members, so testing it first selects the same member.
    if (ArrayBufferIsView(value)) {
        return convert.toBufferSource(value, context);
    }

    if (isReadableStream(value) || isBlob(value) || isFormData(value)) {
        return value;
    }

    if (convert.isBufferSource(value)) {
        return convert.toBufferSource(value, context);
    }

    if (isURLSearchParams(value)) {
        return value;
    }

    // Like Node's fetch, accept any async iterable, such as a Node Readable. Next.js
    // passes incoming Node requests to Request this way.
    const iteratorMethod = (value as any)[SymbolAsyncIterator];

    if (typeof iteratorMethod === 'function') {
        return iterableStream(value, iteratorMethod, context);
    }

    return convert.toUSVString(value, context);
}

function iterableChunk(chunk: unknown, context: string): Uint8Array {
    if (typeof chunk === 'string') return encodeUtf8(chunk);

    const convert = conversions();

    if (chunk !== null && typeof chunk === 'object' && convert.isBufferSource(chunk)) {
        // Copy, because the producer may reuse its buffer after yielding it.
        return convert.bufferSourceCopy(chunk as ArrayBufferView | ArrayBuffer);
    }

    throw new TypeError(`${context}: An async iterable body must yield strings or bytes`);
}

// Undici's ReadableStreamFrom: each chunk becomes a Uint8Array and empty chunks are skipped.
function iterableStream(
    iterable: unknown,
    iteratorMethod: Function,
    context: string,
): ReadableStream {
    const iterator = ReflectApply(iteratorMethod, iterable, []);

    if (iterator === null || typeof iterator !== 'object') {
        throw new TypeError(`${context}: The body's async iterator is not an object`);
    }

    const next = iterator.next;
    const bytes = {
        async next() {
            while (true) {
                const result: IteratorResult<unknown> = await ReflectApply(next, iterator, []);

                if (result.done) return { done: true, value: undefined };

                const chunk = iterableChunk(result.value, context);

                if (TypedArrayByteLength(chunk) !== 0) return { done: false, value: chunk };
            }
        },
        async return(reason: unknown) {
            const close = iterator.return;

            if (close !== undefined) await ReflectApply(close, iterator, [reason]);

            return { done: true, value: undefined };
        },
    };

    return createReadableStreamFromIterable({
        [SymbolAsyncIterator]() {
            return bytes;
        },
    });
}

function lazyBody(source: string | Uint8Array | Blob): BodyRecord {
    return {
        stream: null,
        source,
        owned: true,
        disturbed: false,
    };
}

/** A body over a string, as Response.json() and URLSearchParams bodies use. */
export function textBody(text: string): BodyRecord {
    return lazyBody(text);
}

// https://fetch.spec.whatwg.org/#concept-bodyinit-extract, for a converted BodyInit.
export function extractBody(object: unknown, keepalive: boolean): ExtractedBody {
    if (typeof object === 'string') {
        return { body: lazyBody(object), type: 'text/plain;charset=UTF-8' };
    }

    if (ArrayBufferIsView(object)) {
        return bufferSourceBody(object as ArrayBufferView);
    }

    if (isReadableStream(object)) {
        if (keepalive) {
            throw new TypeError('A keepalive request cannot have a ReadableStream body');
        }

        if (isReadableStreamDisturbed(object) || isReadableStreamLocked(object)) {
            throw new TypeError('The ReadableStream body is disturbed or locked');
        }

        return {
            body: {
                stream: object,
                source: null,
                owned: false,
                disturbed: false,
            },
            type: null,
        };
    }

    if (isBlob(object)) {
        const type = blobType(object);

        return { body: lazyBody(object), type: type === '' ? null : type };
    }

    if (isFormData(object)) {
        return encodeMultipart(object);
    }

    if (isURLSearchParams(object)) {
        return {
            body: lazyBody(serializeURLSearchParams(object)),
            type: 'application/x-www-form-urlencoded;charset=UTF-8',
        };
    }

    return bufferSourceBody(object as ArrayBuffer);
}

// The bytes are copied, so later changes to the buffer do not affect the body.
function bufferSourceBody(source: ArrayBufferView | ArrayBuffer): ExtractedBody {
    return { body: lazyBody(conversions().bufferSourceCopy(source)), type: null };
}

// https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#multipart/form-data-encoding-algorithm
// The result is a Blob whose parts share the contents of File entries.
function encodeMultipart(formData: FormData): ExtractedBody {
    const boundary = multipartBoundary();
    const { names, values } = formDataEntries(formData);
    const parts: (string | Blob)[] = [];
    let header = '';

    for (let index = 0; index < names.length; index++) {
        const name = escapeMultipartName(normalizeLineBreaks(names[index]));
        const value = values[index];

        header += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;

        if (typeof value === 'string') {
            header += `\r\n\r\n${normalizeLineBreaks(value)}\r\n`;
            continue;
        }

        const filename = escapeMultipartName((value as File).name);
        const type = blobType(value);

        header += `; filename="${filename}"\r\n`;
        header += `Content-Type: ${type === '' ? 'application/octet-stream' : type}\r\n\r\n`;
        parts[parts.length] = header;
        parts[parts.length] = value as Blob;
        header = '\r\n';
    }

    parts[parts.length] = `${header}--${boundary}--\r\n`;

    return {
        body: lazyBody(createBlobFromParts(parts, '')),
        type: `multipart/form-data; boundary=${boundary}`,
    };
}

// Replace CR not followed by LF and LF not preceded by CR with CRLF.
function normalizeLineBreaks(value: string): string {
    let result = '';
    let start = 0;

    for (let index = 0; index < value.length; index++) {
        const code = StringPrototypeCharCodeAt(value, index);

        if (code === 0x0d) {
            if (StringPrototypeCharCodeAt(value, index + 1) === 0x0a) {
                index++;
                continue;
            }
        } else if (code !== 0x0a) {
            continue;
        }

        result += `${StringPrototypeSlice(value, start, index)}\r\n`;
        start = index + 1;
    }

    return start === 0 ? value : result + StringPrototypeSlice(value, start);
}

function escapeMultipartName(value: string): string {
    let result = '';
    let start = 0;

    for (let index = 0; index < value.length; index++) {
        const code = StringPrototypeCharCodeAt(value, index);
        let escape: string;

        if (code === 0x0a) {
            escape = '%0A';
        } else if (code === 0x0d) {
            escape = '%0D';
        } else if (code === 0x22) {
            escape = '%22';
        } else {
            continue;
        }

        result += StringPrototypeSlice(value, start, index) + escape;
        start = index + 1;
    }

    return start === 0 ? value : result + StringPrototypeSlice(value, start);
}

// https://fetch.spec.whatwg.org/#body-unusable
export function isBodyUnusable(body: BodyRecord | null): boolean {
    if (body === null) {
        return false;
    }

    if (body.stream === null) {
        return body.disturbed;
    }

    return isReadableStreamDisturbed(body.stream) || isReadableStreamLocked(body.stream);
}

// https://fetch.spec.whatwg.org/#dom-body-bodyused
export function isBodyUsed(body: BodyRecord | null): boolean {
    if (body === null) {
        return false;
    }

    return body.stream === null ? body.disturbed : isReadableStreamDisturbed(body.stream);
}

/** Consume an unmaterialized, finite body for an owned native transport snapshot.
 * Existing streams (including exposed or teed streams) and Blobs use the streaming path.
 */
export function takeFixedBody(body: BodyRecord): string | Uint8Array | undefined {
    if (body.stream !== null || body.disturbed) return undefined;
    const source = body.source;
    if (source === null || isBlob(source)) return undefined;
    body.disturbed = true;
    return source;
}

/** The stream of a body, created from its source on first use. */
export function bodyStream(body: BodyRecord): ReadableStream {
    if (body.stream !== null) {
        return body.stream;
    }

    const source = body.source;
    let stream: ReadableStream;

    if (body.disturbed) {
        // The source was already read without a stream. Its stream must appear read.
        stream = createBytesReadableStream(new Uint8Array(0));
        readAllBytes(stream, noop, noop);
    } else if (typeof source === 'string') {
        stream = createBytesReadableStream(encodeUtf8(source));
    } else if (isBlob(source)) {
        stream = createNativeReadableStream(blobSourceHandle(source));
    } else {
        const bytes = source as Uint8Array;

        stream = createBytesReadableStream(body.owned ? bytes : new Uint8Array(bytes));
        body.owned = false;
    }

    body.stream = stream;

    return stream;
}

function noop(): void {}

// https://fetch.spec.whatwg.org/#concept-body-clone
export function cloneBody(body: BodyRecord): BodyRecord {
    if (body.stream === null) {
        body.owned = false;

        return {
            stream: null,
            source: body.source,
            owned: false,
            disturbed: false,
        };
    }

    const branches = teeReadableStream(body.stream);

    body.stream = branches[0];

    return {
        stream: branches[1],
        source: body.source,
        owned: false,
        disturbed: false,
    };
}

/**
 * The body of a Request created from another Request. The other Request's body becomes
 * used. https://fetch.spec.whatwg.org/#concept-body-create-proxy
 */
export function proxyBody(body: BodyRecord): BodyRecord {
    if (body.stream === null) {
        const proxy: BodyRecord = {
            stream: null,
            source: body.source,
            owned: body.owned,
            disturbed: false,
        };

        body.owned = false;
        body.disturbed = true;

        return proxy;
    }

    const identity = createTransformStream((chunk, controller) => enqueue(controller, chunk));

    return {
        stream: pipeThroughTransform(body.stream, identity),
        source: body.source,
        owned: false,
        disturbed: false,
    };
}

// https://fetch.spec.whatwg.org/#concept-body-consume-body
export function consumeBody(
    body: BodyRecord | null,
    kind: ConsumeKind,
    headers: HeadersRecord,
): Promise<unknown> {
    if (isBodyUnusable(body)) {
        return PromiseReject(new TypeError('The body has already been read or is locked'));
    }

    try {
        if (body === null) {
            return PromiseResolve(packageBytes(new Uint8Array(0), kind, headers));
        }

        if (body.stream === null) {
            body.disturbed = true;

            return PromiseResolve(packageSource(body, kind, headers));
        }

        const deferred = PromiseWithResolvers();

        readAllBytes(
            body.stream,
            (bytes) => {
                try {
                    deferred.resolve(packageBytes(bytes, kind, headers));
                } catch (error) {
                    deferred.reject(error);
                }
            },
            deferred.reject,
        );

        return deferred.promise;
    } catch (error) {
        return PromiseReject(error);
    }
}

// https://fetch.spec.whatwg.org/#dom-body-textstream
// The body is decoded as UTF-8 whatever charset its Content-Type names.
export function bodyTextStream(body: BodyRecord | null): ReadableStream {
    if (isBodyUnusable(body)) {
        throw new TypeError('The body has already been read or is locked');
    }

    const stream = body === null ? createBytesReadableStream(new Uint8Array(0)) : bodyStream(body);
    const decoder = new TextDecoder();
    const decode = createTransformStream(
        (chunk, controller) => {
            if (TypedArrayTag(chunk) !== 'Uint8Array') {
                throw new TypeError('The body produced a chunk that is not a Uint8Array');
            }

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

    return pipeThroughTransform(stream, decode);
}

// The MIME type of a Request or Response, serialized, or the empty string.
// https://fetch.spec.whatwg.org/#concept-body-mime-type
function mimeTypeString(headers: HeadersRecord): string {
    const mimeType = extractMimeType(headers);

    return mimeType === null ? '' : serializeMimeType(mimeType);
}

// Package the source of a body that has no stream, without creating one.
function packageSource(body: BodyRecord, kind: ConsumeKind, headers: HeadersRecord): unknown {
    const source = body.source;

    if (typeof source === 'string') {
        switch (kind) {
            case 'text':
                return stripByteOrderMark(source);
            case 'json':
                return JSONParse(stripByteOrderMark(source));
            case 'blob':
                return createBlobFromParts([source], mimeTypeString(headers));
            case 'formData':
                return packageFormData(source, headers);
            default:
                return packageBytes(encodeUtf8(source), kind, headers);
        }
    }

    if (isBlob(source)) {
        switch (kind) {
            case 'text':
                return readBlobText(source);
            case 'json':
                return JSONParse(readBlobText(source));
            case 'blob':
                return retypeBlob(source, mimeTypeString(headers));
            case 'formData':
                return packageFormData(source, headers);
            default:
                return packageBytes(readBlobBytes(source), kind, headers);
        }
    }

    const bytes = source as Uint8Array;
    const owned = body.owned;

    body.owned = false;

    if (kind === 'arrayBuffer' || kind === 'bytes') {
        return packageBytes(owned ? bytes : new Uint8Array(bytes), kind, headers);
    }

    return packageBytes(bytes, kind, headers);
}

// UTF-8 decoding removes a leading byte order mark. A string source encodes to UTF-8 and
// decodes back unchanged, except for that mark.
function stripByteOrderMark(text: string): string {
    return StringPrototypeCharCodeAt(text, 0) === 0xfeff ? StringPrototypeSlice(text, 1) : text;
}

let utf8Decoder: TextDecoder | undefined;
let utf8DecoderWithBOM: TextDecoder | undefined;

function decodeUtf8(bytes: Uint8Array): string {
    utf8Decoder ??= new TextDecoder();

    return decodeWith(utf8Decoder, bytes, false);
}

function decodeUtf8KeepingBOM(bytes: Uint8Array): string {
    utf8DecoderWithBOM ??= new TextDecoder('utf-8', { ignoreBOM: true });

    return decodeWith(utf8DecoderWithBOM, bytes, false);
}

// A Uint8Array whose buffer holds exactly its bytes, as ArrayBuffer and Uint8Array results
// must not expose other memory.
function exactBytes(bytes: Uint8Array): Uint8Array {
    const buffer = TypedArrayBuffer(bytes);

    if (
        TypedArrayByteOffset(bytes) === 0 &&
        TypedArrayByteLength(bytes) === ArrayBufferByteLength(buffer)
    ) {
        return bytes;
    }

    return new Uint8Array(bytes);
}

// https://fetch.spec.whatwg.org/#concept-body-package-data
function packageBytes(bytes: Uint8Array, kind: ConsumeKind, headers: HeadersRecord): unknown {
    switch (kind) {
        case 'arrayBuffer':
            return TypedArrayBuffer(exactBytes(bytes));
        case 'bytes':
            return exactBytes(bytes);
        case 'blob':
            return createBlobFromBytes(bytes, mimeTypeString(headers));
        case 'formData':
            return packageFormData(bytes, headers);
        case 'json':
            return JSONParse(decodeUtf8(bytes));
        case 'text':
            return decodeUtf8(bytes);
    }
}

// https://fetch.spec.whatwg.org/#ref-for-concept-body-package-data, the FormData steps.
function packageFormData(source: string | Uint8Array | Blob, headers: HeadersRecord): FormData {
    const mimeType = extractMimeType(headers);
    const type = mimeType === null ? null : essence(mimeType);

    if (
        mimeType !== null &&
        type === 'multipart/form-data' &&
        MapPrototypeHas(mimeType.parameters, 'boundary')
    ) {
        const boundary = MapPrototypeGet(mimeType.parameters, 'boundary') as string;
        const input =
            typeof source === 'string'
                ? encodeUtf8(source)
                : isBlob(source)
                  ? blobHandle(source)
                  : source;

        return decodeMultipart(input, boundary);
    }

    if (type === 'application/x-www-form-urlencoded') {
        const text =
            typeof source === 'string'
                ? source
                : decodeUtf8KeepingBOM(isBlob(source) ? readBlobBytes(source) : source);
        const entries = parseURLEncoded(text);
        const names: string[] = [];
        const values: string[] = [];

        for (let index = 0; index < entries.length; index += 2) {
            names[names.length] = entries[index];
            values[values.length] = entries[index + 1];
        }

        return createFormData(names, values);
    }

    throw new TypeError('The body cannot be parsed as FormData because of its Content-Type');
}

function decodeMultipart(input: unknown, boundary: string): FormData {
    const entries = multipartParse(input, boundary);

    if (entries === null) {
        throw new TypeError('The body is not valid multipart/form-data');
    }

    const names: string[] = [];
    const values: (string | File)[] = [];

    for (let index = 0; index < entries.length; index += 4) {
        const filename = entries[index + 1] as string | null;

        names[names.length] = entries[index] as string;
        values[values.length] =
            filename === null
                ? (entries[index + 3] as string)
                : createFileFromHandle(
                      entries[index + 3] as any,
                      entries[index + 2] as string,
                      filename,
                  );
    }

    return createFormData(names, values);
}
