import {
    setTimeout as setTimeoutCb,
    setImmediate as setImmediateCb,
    setInterval as setIntervalCb,
    clearInterval,
} from 'node:timers';

import { primordials } from 'tuki:core/primordials';

const { Promise } = primordials;
const PromiseWithResolvers = Promise.withResolvers.bind(Promise);

export async function setTimeout(delay = 1, value) {
    const { promise, resolve } = PromiseWithResolvers();

    setTimeoutCb(() => resolve(value), delay);

    return promise;
}

export async function setImmediate(value) {
    const { promise, resolve } = PromiseWithResolvers();

    setImmediateCb(() => resolve(value));

    return promise;
}

export async function* setInterval(delay = 1, value) {
    let pending = 0;
    let wake;

    const id = setIntervalCb(() => {
        pending++;

        if (wake) {
            wake();
            wake = undefined;
        }
    }, delay);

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