import { primordials } from 'tuki:core/primordials';
import { queueNextTick } from 'tuki:node/ops';
import { codedError, invalidArgType } from 'tuki:node/errors';
import { Readable, Writable } from 'tuki:node-stream/core';
import { isReadableStream, isWritableStream } from 'tuki:streams/private';

const {
    ArrayIsArray,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypePop,
    Promise: PromiseCtor,
    PromisePrototypeThen,
    Error,
    ReflectApply,
    SymbolIterator,
    SymbolAsyncIterator,
} = primordials;
const noop = () => {};
const streamError = (code, message) => codedError(Error, code, message);

function abortError(signal) {
    const error = streamError('ABORT_ERR', 'The operation was aborted') as Error & {
        cause: unknown;
    };
    error.name = 'AbortError';
    error.cause = signal.reason;
    return error;
}

export function finished(stream, options, callback?) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    options ??= {};
    if (typeof callback !== 'function')
        throw invalidArgType('callback', 'of type function', callback);
    const signal = options.signal;
    let done = false;
    let detached = false;
    let release = noop;
    const cleanups = [];
    function cleanup() {
        if (detached) return;
        detached = true;
        for (let i = 0; i < cleanups.length; i++) cleanups[i]();
    }
    function settle(error?) {
        if (done || detached) return;
        done = true;
        release();
        if (options.cleanup) cleanup();
        ReflectApply(callback, stream, [error]);
    }
    function aborted() {
        settle(abortError(signal));
    }
    if (signal) {
        signal.addEventListener('abort', aborted, { once: true });
        ArrayPrototypePush(cleanups, () => signal.removeEventListener('abort', aborted));
        if (signal.aborted) {
            queueNextTick(aborted);
            return cleanup;
        }
    }

    if (isReadableStream(stream) || isWritableStream(stream)) {
        // The public Web API does not expose a closed promise without acquiring a lock.
        // For now observe unlocked Web Streams only, and release our lock on settlement.
        const handle = isReadableStream(stream) ? stream.getReader() : stream.getWriter();
        release = () => {
            handle.releaseLock();
            release = noop;
        };
        ArrayPrototypePush(cleanups, () => release());
        PromisePrototypeThen(handle.closed, () => settle(), settle);
        return cleanup;
    }

    if (typeof stream?.on !== 'function') {
        cleanup();
        throw invalidArgType('stream', 'a stream', stream);
    }
    const readable =
        options.readable !== false &&
        (stream._readableState !== undefined || typeof stream.readable === 'boolean');
    const writable =
        options.writable !== false &&
        (stream._writableState !== undefined || typeof stream.writable === 'boolean');
    let readDone = !readable || stream.readableEnded === true;
    let writeDone = !writable || stream.writableFinished === true;
    function check() {
        if (stream.errored != null && options.error !== false) {
            settle(stream.errored);
            return;
        }
        if (readDone && writeDone) settle();
    }
    function end() {
        readDone = true;
        check();
    }
    function finish() {
        writeDone = true;
        check();
    }
    function close() {
        if (stream.errored != null && options.error !== false) settle(stream.errored);
        else if (readDone && writeDone) settle();
        else settle(streamError('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'));
    }
    function error(reason) {
        settle(reason);
    }
    function listen(name, fn) {
        stream.on(name, fn);
        ArrayPrototypePush(cleanups, () => stream.removeListener(name, fn));
    }
    listen('end', end);
    listen('finish', finish);
    listen('close', close);
    if (options.error !== false) listen('error', error);
    queueNextTick(() => {
        if (stream.closed || stream.destroyed) close();
        else check();
    });
    return cleanup;
}

export function finishedPromise(stream, options?) {
    return new PromiseCtor<void>((resolve, reject) => {
        finished(stream, options, (error) => (error ? reject(error) : resolve()));
    });
}

function asReadable(value) {
    if (isReadableStream(value)) return Readable.fromWeb(value);
    if (typeof value?.pipe === 'function' && typeof value?.on === 'function') return value;
    return Readable.from(value);
}
function asWritable(value) {
    return isWritableStream(value) ? Writable.fromWeb(value) : value;
}
function iterable(value) {
    return (
        typeof value?.[SymbolAsyncIterator] === 'function' ||
        typeof value?.[SymbolIterator] === 'function'
    );
}

// Callback and promise entrypoints share this pipeline, with failure teardown of all
// participating streams. Functions receive an async iterable and an abort signal.
function startPipeline(stages, options, callback) {
    if (stages.length < 2) throw invalidArgType('streams', 'at least two pipeline stages', stages);
    const streams = [];
    const cleanups = [];
    const controller = new AbortController();
    const signal = options?.signal;
    let failed = false,
        setup = true,
        pending = 0,
        value,
        last;
    const end = options?.end !== false;
    const abort = () => fail(abortError(signal));
    function cleanup() {
        if (signal) signal.removeEventListener('abort', abort);
        for (let i = 0; i < cleanups.length; i++) cleanups[i]();
    }
    function fail(error) {
        if (failed) return;
        failed = true;
        controller.abort(error);
        for (let i = 0; i < streams.length; i++) {
            const stream = streams[i];
            // Destroy may deliver the error after cleanup. Keep an error listener
            // installed so failure is reported through the pipeline callback.
            if (!stream.destroyed) {
                stream.on('error', noop);
                stream.destroy?.(error);
            }
        }
        cleanup();
        queueNextTick(() => callback(error));
    }
    function check() {
        if (!setup && !failed && pending === 0) {
            failed = true;
            cleanup();
            queueNextTick(() => callback(undefined, value));
        }
    }
    function observe(stream, read, write) {
        ArrayPrototypePush(streams, stream);
        pending++;
        const detach = finished(stream, { readable: read, writable: write }, (error) => {
            if (error) fail(error);
            else {
                pending--;
                check();
            }
        });
        ArrayPrototypePush(cleanups, detach);
    }
    try {
        const source =
            typeof stages[0] === 'function' ? stages[0]({ signal: controller.signal }) : stages[0];
        let current = asReadable(source);
        observe(current, true, false);
        for (let i = 1; i < stages.length; i++) {
            const stage = stages[i];
            const final = i === stages.length - 1;
            if (typeof stage === 'function') {
                const result = stage(current, { signal: controller.signal });
                if (final && !iterable(result) && !isReadableStream(result)) {
                    pending++;
                    PromisePrototypeThen(
                        primordials.PromiseResolve(result),
                        (result) => {
                            value = result;
                            pending--;
                            check();
                        },
                        fail,
                    );
                    last = current;
                } else {
                    current = asReadable(result);
                    observe(current, true, false);
                    last = current;
                    if (final) {
                        // Drain a final iterable so that pipeline completion is observable.
                        pending++;
                        async function consume() {
                            for await (const _ of current) {
                            }
                        }
                        PromisePrototypeThen(
                            consume(),
                            () => {
                                pending--;
                                check();
                            },
                            fail,
                        );
                    }
                }
            } else {
                const destination = asWritable(stage);
                if (
                    typeof destination?.write !== 'function' ||
                    typeof destination?.on !== 'function'
                ) {
                    throw invalidArgType('destination', 'a writable stream', stage);
                }
                if (final && !end) {
                    ArrayPrototypePush(streams, destination);
                    destination.on('error', fail);
                    ArrayPrototypePush(cleanups, () => destination.removeListener('error', fail));
                } else observe(destination, !final, true);
                current.pipe(destination, { end: !final || end });
                current = destination;
                last = destination;
            }
        }
        if (signal) {
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
        }
    } catch (error) {
        fail(error);
    }
    setup = false;
    check();
    return last;
}

function parseStages(args, promise) {
    let callback;
    if (!promise) {
        callback = ArrayPrototypePop(args);
        if (typeof callback !== 'function')
            throw invalidArgType('callback', 'of type function', callback);
    }
    let options = {};
    const tail = args[args.length - 1];
    if (
        tail &&
        typeof tail === 'object' &&
        !ArrayIsArray(tail) &&
        typeof tail.write !== 'function' &&
        !isWritableStream(tail) &&
        !iterable(tail) &&
        !isReadableStream(tail)
    )
        options = ArrayPrototypePop(args);
    const stages = args.length === 1 && ArrayIsArray(args[0]) ? ArrayPrototypeSlice(args[0]) : args;
    return { stages, options, callback };
}

export function pipeline(...args) {
    const { stages, options, callback } = parseStages(args, false);
    return startPipeline(stages, options, callback);
}
export function pipelinePromise(...args) {
    return new PromiseCtor((resolve, reject) => {
        const { stages, options } = parseStages(args, true);
        startPipeline(stages, options, (error, value) => (error ? reject(error) : resolve(value)));
    });
}
