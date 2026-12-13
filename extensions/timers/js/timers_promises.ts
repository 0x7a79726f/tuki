import {
    setTimeout as setTimeoutCb,
    setImmediate as setImmediateCb,
    setInterval as setIntervalCb,
    clearInterval,
} from 'tuki:timers/mod';

import { primordials } from 'tuki:core/primordials';

const { PromiseWithResolvers, TypeError } = primordials;

function referenced(options?: { ref?: boolean }): boolean {
    if (options === undefined) return true;
    if (options === null || typeof options !== 'object')
        throw new TypeError('options must be an object');
    const ref = options.ref;
    if (ref !== undefined && typeof ref !== 'boolean')
        throw new TypeError('options.ref must be a boolean');
    return ref !== false;
}

export async function setTimeout(delay = 1, value?, options?: { ref?: boolean }) {
    const ref = referenced(options);
    const { promise, resolve } = PromiseWithResolvers();

    const handle = setTimeoutCb(() => resolve(value), delay);
    if (!ref) handle.unref();

    return promise;
}

export async function setImmediate(value?, options?: { ref?: boolean }) {
    const ref = referenced(options);
    const { promise, resolve } = PromiseWithResolvers();

    const handle = setImmediateCb(() => resolve(value));
    if (!ref) handle.unref();

    return promise;
}

export async function* setInterval(delay = 1, value?, options?: { ref?: boolean }) {
    const ref = referenced(options);
    let pending = 0;
    let wake;

    const id = setIntervalCb(() => {
        pending++;

        if (wake) {
            wake();
            wake = undefined;
        }
    }, delay);
    if (!ref) id.unref();

    try {
        while (true) {
            if (pending === 0) {
                const { promise, resolve } = PromiseWithResolvers();

                wake = resolve;

                await promise;
            }

            while (pending > 0) {
                pending--;
                yield value;
            }
        }
    } finally {
        clearInterval(id);
    }
}

export const scheduler = {
    wait(delay) {
        return setTimeout(delay);
    },

    yield() {
        return setImmediate();
    },
};

export default {
    setTimeout,
    setImmediate,
    setInterval,
    scheduler,
};
