// Standalone Fetch: no document origin, CORS enforcement, cookie jar or browser cache.
import { primordials } from 'tuki:core/primordials';
import { prepare } from 'tuki:tls/private';
import { Request, requestForFetch, createNetworkResponse } from 'tuki:fetch/interfaces';
import type { Response } from 'tuki:fetch/interfaces';
import { headersRecord } from 'tuki:fetch/headers';
import { fetchDataURL } from 'tuki:fetch/data-url';
import { bodyStream, consumeBody, isBodyUnusable } from 'tuki:fetch/body';
import type { BodyRecord } from 'tuki:fetch/body';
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
    WeakRef,
    WeakRefPrototypeDeref,
} = primordials;

function noop(): void {}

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

    if (StringPrototypeStartsWith(state.url, 'data:')) return fetchDataURL(state.url, state.method);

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
        const status = result[0];
        const statusText = result[1];
        const urls = result[2];
        const names = result[3];
        const values = result[4];
        const source = result[5];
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
