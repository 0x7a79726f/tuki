// fs.watch(), fs.watchFile() and fs.promises.watch(), following Node's
// lib/internal/fs/watchers.js. Change notifications come from one native watcher per
// runtime. watchFile() polls stat() on a timer like libuv's uv_fs_poll.

import { EventEmitter } from 'node:events';
import { setTimeout, clearTimeout } from 'node:timers';
import types from 'node:util/types';
import { primordials } from 'tuki:core/primordials';
import { fsWatchClose, fsWatchRef, fsWatchStart, fsWatchWait } from 'tuki:fs/ops';
import { globCompile, globMatch, queueNextTick } from 'tuki:node/ops';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateBoolean,
    validateFunction,
    validateNumber,
    validateObject,
    validateOneOf,
    validateUint32,
} from 'tuki:node/errors';
import { nativePath } from 'tuki:node/path-impl';
import { encodeName, fsError, getOptions, getValidatedPath } from 'tuki:fs/helpers';
import { statValuesAsync, statsFromValues } from 'tuki:fs/path_api';
import process, { platform } from 'node:process';

const {
    DateNow,
    Error,
    ArrayIsArray,
    ArrayPrototypePush,
    ArrayPrototypeShift,
    Map: MapCtor,
    MapPrototypeDelete,
    MapPrototypeGet,
    MapPrototypeSet,
    ObjectSetPrototypeOf,
    PromisePrototypeThen,
    PromiseWithResolvers,
    RegExpPrototypeExec,
    StringPrototypeIncludes,
    Symbol,
    ReflectApply,
} = primordials;

const kUseBigint = Symbol('kUseBigint');
const isWindows = platform === 'win32';
const isMacOS = platform === 'darwin';

// Indices into the native stat values that libuv's statbuf_eq() compares, plus the
// nanosecond halves of the timestamps.
const comparedStatFields = [0, 1, 3, 4, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17];
const zeroStatValues = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function abortError(signal: AbortSignal) {
    const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted') as Error & {
        cause: unknown;
    };

    error.name = 'AbortError';
    error.cause = signal.reason;

    return error;
}

function validateAbortSignal(signal: unknown, name: string) {
    if (
        signal !== undefined &&
        (signal === null || typeof signal !== 'object' || !('aborted' in signal))
    ) {
        throw invalidArgType(name, 'an instance of AbortSignal', signal);
    }
}

function validateIgnoreOption(value: unknown, name: string) {
    if (value == null) {
        return;
    }

    const matchers = ArrayIsArray(value) ? value : [value];

    for (let index = 0; index < matchers.length; index++) {
        const matcher = matchers[index];
        const field = ArrayIsArray(value) ? `${name}[${index}]` : name;

        if (typeof matcher === 'string') {
            if (matcher.length === 0) {
                throw invalidArgValue(field, matcher, 'must be a non-empty string');
            }
        } else if (!types.isRegExp(matcher) && typeof matcher !== 'function') {
            throw invalidArgType(
                field,
                'one of type string or function or an instance of RegExp',
                matcher,
            );
        }
    }
}

function globMatcher(pattern: string) {
    const handle = globCompile(pattern, isWindows, isWindows || isMacOS, true);

    // Node compiles these patterns with minimatch's matchBase, so a pattern without a
    // slash is matched against the last path segment.
    const matchBase = !StringPrototypeIncludes(pattern, '/');

    return (filename: string) => {
        const target = matchBase ? nativePath.basename(filename) : filename;

        return globMatch(handle, target);
    };
}

type IgnoreMatcher = (filename: any) => boolean;

function createIgnoreMatcher(ignore: unknown): IgnoreMatcher | null {
    if (ignore == null) {
        return null;
    }

    const matchers = ArrayIsArray(ignore) ? ignore : [ignore];
    const compiled: IgnoreMatcher[] = [];

    for (let index = 0; index < matchers.length; index++) {
        const matcher = matchers[index];

        if (typeof matcher === 'string') {
            ArrayPrototypePush(compiled, globMatcher(matcher));
        } else if (types.isRegExp(matcher)) {
            ArrayPrototypePush(
                compiled,
                (filename) => RegExpPrototypeExec(matcher, filename) !== null,
            );
        } else {
            ArrayPrototypePush(compiled, matcher);
        }
    }

    return (filename) => {
        for (let index = 0; index < compiled.length; index++) {
            if (compiled[index](filename)) {
                return true;
            }
        }

        return false;
    };
}

function watchStartError(error: unknown, filename: string) {
    const converted = fsError(error) as Error & { filename?: string };
    converted.filename = filename;

    return converted;
}

function runtimeError(message: string, filename: string) {
    const error = new Error(message) as Error & {
        filename?: string;
        syscall?: string;
    };
    error.syscall = 'watch';
    error.filename = filename;

    return error;
}

/**
 * Delivers native change batches for one watch until it closes. `onChange` receives
 * each event and returns false to stop.
 */
function pump(id: number, onChange: (kind: string, value: string) => boolean) {
    PromisePrototypeThen(fsWatchWait(id), (changes: string[]) => {
        if (changes.length === 0) {
            return;
        }

        for (let index = 0; index < changes.length; index += 2) {
            if (!onChange(changes[index], changes[index + 1])) {
                return;
            }
        }

        pump(id, onChange);
    });
}

interface WatchHandle {
    id: number;
}

export function FSWatcher(this: any) {
    ReflectApply(EventEmitter, this, []);

    this._handle = null;
    this._ignoreMatcher = null;
}
ObjectSetPrototypeOf(FSWatcher.prototype, EventEmitter.prototype);
ObjectSetPrototypeOf(FSWatcher, EventEmitter);

function startWatcher(
    watcher: any,
    filename: string,
    persistent: boolean,
    recursive: boolean,
    encoding: string | undefined,
) {
    let id: number;

    try {
        id = fsWatchStart(nativePath.toNamespacedPath(filename), recursive, persistent);
    } catch (error) {
        throw watchStartError(error, filename);
    }

    const handle: WatchHandle = { id };
    watcher._handle = handle;

    pump(id, (kind, value) => {
        if (watcher._handle !== handle) {
            return false;
        }

        if (kind === 'error') {
            // Like Node, a failed watch closes without emitting 'close'.
            fsWatchClose(id);
            watcher._handle = null;
            watcher.emit('error', runtimeError(value, filename));

            return false;
        }

        if (watcher._ignoreMatcher?.(value)) {
            return true;
        }

        watcher.emit('change', kind, encodeName(value, encoding));

        return true;
    });
}

FSWatcher.prototype.close = function close() {
    if (this._handle === null) {
        return;
    }

    fsWatchClose(this._handle.id);
    this._handle = null;

    queueNextTick(() => this.emit('close'));
};

FSWatcher.prototype.ref = function ref() {
    if (this._handle !== null) {
        fsWatchRef(this._handle.id, true);
    }

    return this;
};

FSWatcher.prototype.unref = function unref() {
    if (this._handle !== null) {
        fsWatchRef(this._handle.id, false);
    }

    return this;
};

export function watch(filename, options?, listener?) {
    if (typeof options === 'function') {
        listener = options;
    }

    options = { ...getOptions(options) };

    if (options.persistent === undefined) {
        options.persistent = true;
    }

    if (options.recursive === undefined) {
        options.recursive = false;
    }

    validateIgnoreOption(options.ignore, 'options.ignore');
    validateAbortSignal(options.signal, 'options.signal');

    const path = getValidatedPath(filename);
    const watcher = new (FSWatcher as any)();

    watcher._ignoreMatcher = createIgnoreMatcher(options.ignore);
    startWatcher(watcher, path, !!options.persistent, !!options.recursive, options.encoding);

    if (listener) {
        watcher.addListener('change', listener);
    }

    const signal = options.signal;

    if (signal !== undefined) {
        if (signal.aborted) {
            queueNextTick(() => watcher.close());
        } else {
            const onAbort = () => watcher.close();

            signal.addEventListener('abort', onAbort, { once: true });
            watcher.once('close', () => signal.removeEventListener('abort', onAbort));
        }
    }

    return watcher;
}

interface PollState {
    timer: any;
    path: string;
    interval: number;
    referenced: boolean;
    // libuv's busy_polling: 0 before the first result, 1 after a successful stat and
    // the negative errno after a failed one.
    status: number;
    previous: number[];
}

export function StatWatcher(this: any, bigint: boolean) {
    ReflectApply(EventEmitter, this, []);

    this._handle = null;
    this[kUseBigint] = !!bigint;
}
ObjectSetPrototypeOf(StatWatcher.prototype, EventEmitter.prototype);
ObjectSetPrototypeOf(StatWatcher, EventEmitter);

function sameStats(left: number[], right: number[]) {
    for (let index = 0; index < comparedStatFields.length; index++) {
        const field = comparedStatFields[index];

        if (left[field] !== right[field]) {
            return false;
        }
    }

    return true;
}

function schedulePoll(watcher: any, state: PollState, delay: number) {
    state.timer = setTimeout(() => poll(watcher, state), delay);

    if (!state.referenced) {
        state.timer.unref();
    }
}

function emitStatChange(watcher: any, current: number[], previous: number[]) {
    watcher.emit(
        'change',
        statsFromValues(current, watcher[kUseBigint]),
        statsFromValues(previous, watcher[kUseBigint]),
    );
}

function poll(watcher: any, state: PollState) {
    const started = DateNow();

    const next = () => {
        if (watcher._handle !== state) {
            return;
        }

        const elapsed = DateNow() - started;
        const delay = elapsed >= state.interval ? 0 : state.interval - elapsed;

        schedulePoll(watcher, state, delay);
    };

    PromisePrototypeThen(
        statValuesAsync(state.path),
        (values: number[]) => {
            if (watcher._handle !== state) {
                return;
            }

            const changed =
                state.status < 0 || (state.status !== 0 && !sameStats(state.previous, values));
            const previous = state.previous;

            state.status = 1;
            state.previous = values;

            if (changed) {
                emitStatChange(watcher, values, previous);
            }

            next();
        },
        (error: { errno?: number }) => {
            if (watcher._handle !== state) {
                return;
            }

            const errno = typeof error?.errno === 'number' ? error.errno : -1;

            if (state.status !== errno) {
                state.status = errno;
                emitStatChange(watcher, zeroStatValues, state.previous);
            }

            next();
        },
    );
}

StatWatcher.prototype.start = function start(path: string, persistent: boolean, interval) {
    if (this._handle !== null) {
        return;
    }

    validateUint32(interval, 'interval');

    const state: PollState = {
        timer: null,
        path,
        interval,
        referenced: persistent,
        status: 0,
        previous: zeroStatValues,
    };

    this._handle = state;
    schedulePoll(this, state, 0);
};

StatWatcher.prototype.stop = function stop() {
    const state: PollState | null = this._handle;

    if (state === null) {
        return;
    }

    clearTimeout(state.timer);
    this._handle = null;

    queueNextTick(() => this.emit('stop'));
};

StatWatcher.prototype.ref = function ref() {
    const state: PollState | null = this._handle;

    if (state !== null) {
        state.referenced = true;
        state.timer?.ref();
    }

    return this;
};

StatWatcher.prototype.unref = function unref() {
    const state: PollState | null = this._handle;

    if (state !== null) {
        state.referenced = false;
        state.timer?.unref();
    }

    return this;
};

const statWatchers = new MapCtor<string, any>();

export function watchFile(filename, options?, listener?) {
    filename = nativePath.resolve(getValidatedPath(filename));

    if (options === null || typeof options !== 'object') {
        listener = options;
        options = null;
    }

    options = { interval: 5007, persistent: true, ...options };
    validateFunction(listener, 'listener');

    let watcher = MapPrototypeGet(statWatchers, filename);

    if (watcher === undefined) {
        watcher = new (StatWatcher as any)(options.bigint);
        watcher.start(nativePath.toNamespacedPath(filename), options.persistent, options.interval);
        MapPrototypeSet(statWatchers, filename, watcher);
    }

    watcher.addListener('change', listener);

    return watcher;
}

export function unwatchFile(filename, listener?) {
    filename = nativePath.resolve(getValidatedPath(filename));

    const watcher = MapPrototypeGet(statWatchers, filename);

    if (watcher === undefined) {
        return;
    }

    if (typeof listener === 'function') {
        watcher.removeListener('change', listener);
    } else {
        watcher.removeAllListeners('change');
    }

    if (watcher.listenerCount('change') === 0) {
        watcher.stop();
        MapPrototypeDelete(statWatchers, filename);
    }
}

interface WatchEvent {
    eventType: string;
    filename: any;
}

/** fs.promises.watch(): an async iterator of `{ eventType, filename }` objects. */
export async function* watchPromise(filename, options: any = {}) {
    const path = nativePath.toNamespacedPath(getValidatedPath(filename));

    validateObject(options, 'options');

    const settings: any = options;
    const {
        persistent = true,
        recursive = false,
        encoding = 'utf8',
        signal,
        maxQueue = 2048,
        overflow = 'ignore',
        ignore,
    } = settings;

    validateBoolean(persistent, 'options.persistent');
    validateBoolean(recursive, 'options.recursive');
    validateNumber(maxQueue, 'options.maxQueue');
    validateOneOf(overflow, 'options.overflow', ['ignore', 'error']);
    validateAbortSignal(signal, 'options.signal');
    getOptions({ encoding });
    validateIgnoreOption(ignore, 'options.ignore');

    if (signal?.aborted) {
        throw abortError(signal);
    }

    const ignoreMatcher = createIgnoreMatcher(ignore);
    const queue: WatchEvent[] = [];
    let failure: Error | null = null;
    let wake: (() => void) | null = null;

    const notify = () => {
        const resolve = wake;
        wake = null;
        resolve?.();
    };

    let id: number;

    try {
        id = fsWatchStart(path, recursive, persistent);
    } catch (error) {
        throw watchStartError(error, path);
    }

    const onAbort = () => {
        failure = abortError(signal);
        notify();
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    let closed = false;

    pump(id, (kind, value) => {
        if (closed) {
            return false;
        }

        if (kind === 'error') {
            failure = runtimeError(value, path);
            notify();

            return false;
        }

        if (ignoreMatcher?.(value)) {
            return true;
        }

        if (queue.length >= maxQueue) {
            if (overflow === 'error') {
                // Node drops the queued events and reports the overflow next.
                queue.length = 0;
                failure = codedError(
                    Error,
                    'ERR_FS_WATCH_QUEUE_OVERFLOW',
                    `fs.watch() queued more than ${maxQueue} events`,
                );
                notify();

                return false;
            }

            process.emitWarning('fs.watch maxQueue exceeded');

            return true;
        }

        ArrayPrototypePush(queue, {
            __proto__: null,
            eventType: kind,
            filename: encodeName(value, encoding),
        } as WatchEvent);
        notify();

        return true;
    });

    try {
        while (true) {
            if (queue.length > 0) {
                yield ArrayPrototypeShift(queue);
                continue;
            }

            if (failure !== null) {
                throw failure;
            }

            const { promise, resolve } = PromiseWithResolvers<void>();
            wake = resolve;
            await promise;
        }
    } finally {
        closed = true;
        fsWatchClose(id);
        signal?.removeEventListener('abort', onAbort);
    }
}
