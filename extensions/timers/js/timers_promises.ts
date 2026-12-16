import {
    setTimeout as setTimeoutCb,
    setImmediate as setImmediateCb,
    setInterval as setIntervalCb,
    clearTimeout,
    clearImmediate,
    clearInterval,
} from 'tuki:timers/mod';

import { primordials } from 'tuki:core/primordials';

const { PromiseWithResolvers, TypeError, Error, ArrayIsArray, ObjectCreate } = primordials;

function invalid(name: string, expected: string, value: unknown) {
    const received = value === null ? 'null' : typeof value;
    const error: TypeError & { code?: string } = new TypeError(
        'The "' + name + '" argument must be ' + expected + '. Received ' + received,
    );
    error.code = 'ERR_INVALID_ARG_TYPE';
    return error;
}

function abortError(signal) {
    const error: Error & { code?: string } = new Error('The operation was aborted', {
        cause: signal?.reason,
    });
    error.name = 'AbortError';
    error.code = 'ABORT_ERR';
    return error;
}

type Options = { ref?: boolean; signal?: AbortSignal };

function validateOptions(options: Options = {}) {
    if (options === null || typeof options !== 'object' || ArrayIsArray(options))
        throw invalid('options', 'of type object', options);
    const { ref = true, signal } = options;
    if (
        signal !== undefined &&
        (signal === null ||
            typeof signal !== 'object' ||
            typeof signal.aborted !== 'boolean' ||
            typeof signal.addEventListener !== 'function' ||
            typeof signal.removeEventListener !== 'function')
    )
        throw invalid('options.signal', 'an instance of AbortSignal', signal);
    if (typeof ref !== 'boolean') throw invalid('options.ref', 'of type boolean', ref);
    return { ref, signal };
}

function validateDelay(delay) {
    if (typeof delay !== 'number') throw invalid('delay', 'of type number', delay);
}

async function oneShot(schedule, clear, value, options?: Options) {
    const { ref, signal } = validateOptions(options);
    if (signal?.aborted) throw abortError(signal);
    const { promise, resolve, reject } = PromiseWithResolvers();
    let settled = false;
    const handle = schedule(() => {
        if (settled) return;
        settled = true;
        resolve(value);
    });
    if (!ref) handle.unref();
    const onAbort = () => {
        if (settled) return;
        settled = true;
        clear(handle);
        reject(abortError(signal));
    };
    try {
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
        }
        return await promise;
    } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (!settled) clear(handle);
    }
}

export async function setTimeout(delay = 1, value?, options?: Options) {
    validateDelay(delay);
    return oneShot((callback) => setTimeoutCb(callback, delay), clearTimeout, value, options);
}

export async function setImmediate(value?, options?: Options) {
    return oneShot(setImmediateCb, clearImmediate, value, options);
}

export async function* setInterval(delay = 1, value?, options?: Options) {
    validateDelay(delay);
    const { ref, signal } = validateOptions(options);
    if (signal?.aborted) throw abortError(signal);
    let pending = 0;
    let wake;
    const handle = setIntervalCb(() => {
        pending++;
        if (wake) {
            wake();
            wake = undefined;
        }
    }, delay);
    if (!ref) handle.unref();

    const onAbort = () => {
        clearInterval(handle);
        if (wake) {
            wake();
            wake = undefined;
        }
    };
    try {
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
        }
        while (!signal?.aborted) {
            if (pending === 0) {
                const { promise, resolve } = PromiseWithResolvers();
                wake = resolve;
                await promise;
            }
            while (pending > 0 && !signal?.aborted) {
                pending--;
                yield value;
            }
        }
        throw abortError(signal);
    } finally {
        clearInterval(handle);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
}

function invalidThis() {
    const error: TypeError & { code?: string } = new TypeError(
        'Value of "this" must be of type Scheduler',
    );
    error.code = 'ERR_INVALID_THIS';
    return error;
}

class Scheduler {
    constructor() {
        const error: TypeError & { code?: string } = new TypeError('Illegal constructor');
        error.code = 'ERR_ILLEGAL_CONSTRUCTOR';
        throw error;
    }

    wait(delay?, options?: Options) {
        if (this !== scheduler) throw invalidThis();
        return setTimeout(delay, undefined, options);
    }

    yield() {
        if (this !== scheduler) throw invalidThis();
        return setImmediate();
    }
}

export const scheduler = ObjectCreate(Scheduler.prototype);

export default {
    setTimeout,
    setImmediate,
    setInterval,
    scheduler,
};
