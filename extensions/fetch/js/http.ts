// Standalone Fetch: no document origin, CORS enforcement, cookie jar or browser cache.
import { primordials } from 'tuki:core/primordials';
import { prepare } from 'tuki:tls/private';
import { Request, requestForFetch, createNetworkResponse } from 'tuki:fetch/interfaces';
import type { Response } from 'tuki:fetch/interfaces';
import { headersRecord } from 'tuki:fetch/headers';
import { parseMimeType, serializeMimeType } from 'tuki:fetch/mime';
import { bodyStream, consumeBody, isBodyUnusable } from 'tuki:fetch/body';
import type { BodyRecord } from 'tuki:fetch/body';
import { percentDecode } from 'tuki:url/private';
import { fetchAbortHandle, fetchAbort, fetchSend } from 'tuki:fetch/ops';
import {
    abortReason,
    addAbortAlgorithm,
    isAborted,
    removeAbortAlgorithm,
} from 'tuki:events/algorithms';
import type { AbortSignal } from 'tuki:events/interfaces';
import {
    createNativeReadableStream,
    createBytesReadableStream,
    abortNativeReadableStream,
    acquireDefaultReader,
    readDefaultReader,
    cancelDefaultReader,
    releaseDefaultReader,
} from 'tuki:streams/private';

const {
    TypeError,
    Uint8Array,
    TypedArrayTag,
    TypedArrayLength,
    TypedArraySet,
    PromisePrototypeThen,
    StringPrototypeStartsWith,
    StringPrototypeIndexOf,
    StringPrototypeSlice,
    StringPrototypeCharCodeAt,
    StringPrototypeToLowerCase,
    WeakRef,
    WeakRefPrototypeDeref,
} = primordials;

function noop(): void {}

function base64Value(byte: number): number {
    if (byte >= 0x41 && byte <= 0x5a) return byte - 0x41;
    if (byte >= 0x61 && byte <= 0x7a) return byte - 0x61 + 26;
    if (byte >= 0x30 && byte <= 0x39) return byte - 0x30 + 52;
    if (byte === 0x2b) return 62;
    if (byte === 0x2f) return 63;

    return -1;
}

// https://fetch.spec.whatwg.org/#data-url-processor
function stripFragment(url: string): string {
    const fragment = StringPrototypeIndexOf(url, '#');

    return fragment === -1 ? url : StringPrototypeSlice(url, 0, fragment);
}

function decodeDataURL(url: string): [string, Uint8Array] {
    const input = StringPrototypeSlice(stripFragment(url), 5);

    const comma = StringPrototypeIndexOf(input, ',');

    if (comma === -1) throw new TypeError('Invalid data URL');

    let mimeType = StringPrototypeSlice(input, 0, comma);
    const encodedBody = percentDecode(StringPrototypeSlice(input, comma + 1));
    let metadataEnd = mimeType.length;

    while (metadataEnd > 0 && StringPrototypeCharCodeAt(mimeType, metadataEnd - 1) === 0x20) {
        metadataEnd--;
    }

    const metadataWithoutSpaces = StringPrototypeSlice(mimeType, 0, metadataEnd);
    const lowerMetadata = StringPrototypeToLowerCase(metadataWithoutSpaces);
    const base64Suffix = 'base64';
    let base64Start = lowerMetadata.length - base64Suffix.length;
    const hasBase64 = StringPrototypeSlice(lowerMetadata, base64Start) === base64Suffix;

    if (hasBase64) {
        while (
            base64Start > 0 &&
            StringPrototypeCharCodeAt(lowerMetadata, base64Start - 1) === 0x20
        ) {
            base64Start--;
        }
    }

    const base64Separator =
        hasBase64 &&
        base64Start > 0 &&
        StringPrototypeCharCodeAt(lowerMetadata, base64Start - 1) === 0x3b
            ? base64Start - 1
            : -1;
    let body = encodedBody;

    if (base64Separator !== -1) {
        mimeType = StringPrototypeSlice(metadataWithoutSpaces, 0, base64Separator);

        const compact = new Uint8Array(encodedBody.length);
        let compactLength = 0;

        for (let index = 0; index < encodedBody.length; index++) {
            const byte = encodedBody[index];

            if (byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20) {
                continue;
            }

            compact[compactLength++] = byte;
        }

        let length = compactLength;

        if (length % 4 === 0) {
            if (compact[length - 1] === 0x3d) length--;

            if (compact[length - 1] === 0x3d) length--;
        }

        if (length % 4 === 1) throw new TypeError('Invalid data URL');

        body = new Uint8Array(Math.floor((length * 6) / 8));
        let output = 0;

        for (let index = 0; index < length; index += 4) {
            const remaining = length - index;
            const first = base64Value(compact[index]);
            const second = base64Value(compact[index + 1]);

            if (first === -1 || second === -1) throw new TypeError('Invalid data URL');

            body[output++] = (first << 2) | (second >> 4);

            if (remaining > 2) {
                const third = base64Value(compact[index + 2]);

                if (third === -1) throw new TypeError('Invalid data URL');
                body[output++] = ((second & 0x0f) << 4) | (third >> 2);

                if (remaining > 3) {
                    const fourth = base64Value(compact[index + 3]);

                    if (fourth === -1) throw new TypeError('Invalid data URL');
                    body[output++] = ((third & 0x03) << 6) | fourth;
                }
            }
        }
    }

    if (StringPrototypeStartsWith(mimeType, ';')) mimeType = `text/plain${mimeType}`;

    const parsed = parseMimeType(mimeType);

    const defaultMimeType = parseMimeType('text/plain;charset=US-ASCII');

    return [serializeMimeType(parsed ?? defaultMimeType!), body];
}

function fetchDataURL(url: string): Response {
    const [contentType, bytes] = decodeDataURL(url);
    const stream = createBytesReadableStream(bytes);

    return createNetworkResponse(
        200,
        'OK',
        [stripFragment(url)],
        ['content-type'],
        [contentType],
        stream,
    );
}

// Uploads are buffered in this first transport. Reading the body disturbs it; aborting an
// outstanding read cancels the reader without waiting for user-defined cancellation steps.
async function upload(body: BodyRecord, signal: AbortSignal, headers): Promise<Uint8Array> {
    if (isBodyUnusable(body)) throw new TypeError('The request body is unusable');
    if (body.stream === null) return (await consumeBody(body, 'bytes', headers)) as Uint8Array;

    const reader = acquireDefaultReader(bodyStream(body));
    const parts: Uint8Array[] = [];
    let length = 0;
    const abort = () => {
        PromisePrototypeThen(cancelDefaultReader(reader, abortReason(signal)), noop, noop);
    };
    addAbortAlgorithm(signal, abort);
    try {
        if (isAborted(signal)) {
            abort();
            throw abortReason(signal);
        }
        while (true) {
            const entry = await readDefaultReader(reader);
            if (isAborted(signal)) throw abortReason(signal);
            if (entry.done) break;
            if (TypedArrayTag(entry.value) !== 'Uint8Array') {
                PromisePrototypeThen(cancelDefaultReader(reader), noop, noop);
                throw new TypeError('Fetch request body chunks must be Uint8Array values');
            }
            // Copy now: a user-supplied stream may reuse its buffer for another chunk.
            const chunk = new Uint8Array(entry.value as Uint8Array);
            parts[parts.length] = chunk;
            length += TypedArrayLength(chunk);
        }
        const result = new Uint8Array(length);
        let offset = 0;
        for (let i = 0; i < parts.length; i++) {
            TypedArraySet(result, parts[i], offset);
            offset += TypedArrayLength(parts[i]);
        }
        return result;
    } finally {
        removeAbortAlgorithm(signal, abort);
        releaseDefaultReader(reader);
    }
}

export async function fetchRequest(input: unknown, init: unknown = undefined): Promise<Response> {
    const tlsOptions = (init as any)?.tls;
    const tls =
        tlsOptions === undefined || tlsOptions === false
            ? undefined
            : prepare(tlsOptions, false, true);
    const request = new Request(input, init);
    const state = requestForFetch(request);
    const signal = state.signal;
    if (isAborted(signal)) throw abortReason(signal);
    if (
        !StringPrototypeStartsWith(state.url, 'http://') &&
        !StringPrototypeStartsWith(state.url, 'https://') &&
        !StringPrototypeStartsWith(state.url, 'blob:') &&
        !StringPrototypeStartsWith(state.url, 'file:') &&
        !StringPrototypeStartsWith(state.url, 'data:')
    ) {
        throw new TypeError('Unsupported fetch URL scheme');
    }
    // Do not silently bypass requested integrity verification.
    if (state.integrity !== '')
        throw new TypeError('Fetch integrity verification is not implemented');

    if (StringPrototypeStartsWith(state.url, 'data:')) return fetchDataURL(state.url);

    const headers = headersRecord(state.headers);
    const pairs: string[] = [];
    for (let i = 0; i < headers.names.length; i++) {
        pairs[pairs.length] = headers.names[i];
        pairs[pairs.length] = headers.values[i];
    }
    const replayable = state.body === null || state.body.source !== null;
    const payload = state.body === null ? null : await upload(state.body, signal, headers);
    if (isAborted(signal)) throw abortReason(signal);

    const handle = fetchAbortHandle();
    let response: WeakRef<import('tuki:streams/private').ReadableStream> | undefined;
    const abort = () => {
        fetchAbort(handle);
        const stream = response === undefined ? undefined : WeakRefPrototypeDeref(response);
        if (stream !== undefined) abortNativeReadableStream(stream, abortReason(signal));
    };
    const cleanup = () => removeAbortAlgorithm(signal, abort);
    addAbortAlgorithm(signal, abort);
    let keepAbort = false;
    try {
        const result = await fetchSend(handle, state.url, state.method, pairs, payload, {
            replayable,
            redirect: state.redirect,
            tls: tls?.handle ?? null,
            tlsTimeout: tls?.timeout ?? 10000,
        });
        if (isAborted(signal)) throw abortReason(signal);
        const [status, statusText, urls, names, values, source] = result;
        const stream = source === null ? null : createNativeReadableStream(source, cleanup);
        if (stream !== null) {
            response = new WeakRef(stream);
            keepAbort = true;
        }
        return createNetworkResponse(status, statusText, urls, names, values, stream);
    } catch (error) {
        if (isAborted(signal)) throw abortReason(signal);
        throw new TypeError('fetch failed', { cause: error });
    } finally {
        if (!keepAbort) cleanup();
    }
}
