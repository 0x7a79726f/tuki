import {
    scheduleTimer,
    scheduleImmediate,
    cancelTimer,
} from 'tuki:core/ops';

import { primordials } from 'tuki:core/primordials';

const {
    ReflectApply,
    TypeError,
    Number,
} = primordials;

const NumberIsFinite = Number.isFinite;
const NumberIsInteger = Number.isInteger;
const MathTrunc = Math.trunc;
const global = globalThis;

const MAX_DELAY = 2_147_483_647;
const MAX_ID = 0xffffffff;

function normalizeDelay(delay) {
    delay = Number(delay);

    if (
        !NumberIsFinite(delay) ||
        delay < 1 ||
        delay > MAX_DELAY
    ) {
        return 1;
    }

    return MathTrunc(delay);
}

function validateCallback(callback) {
    if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
    }
}

function wrapCallback(callback, args) {
    validateCallback(callback);

    if (args.length === 0) {
        return callback;
    }

    return () => ReflectApply(callback, global, args);
}

function clearTimer(id, immediate) {
    id = Number(id);

    if (
        NumberIsInteger(id) &&
        id > 0 &&
        id <= MAX_ID
    ) {
        cancelTimer(id, immediate);
    }
}

export function setTimeout(callback, delay = 1, ...args) {
    return scheduleTimer(
        wrapCallback(callback, args),
        normalizeDelay(delay),
        false,
    );
}

export function setInterval(callback, delay = 1, ...args) {
    return scheduleTimer(
        wrapCallback(callback, args),
        normalizeDelay(delay),
        true,
    );
}

export function setImmediate(callback, ...args) {
    return scheduleImmediate(
        wrapCallback(callback, args),
    );
}

export function clearTimeout(id) {
    clearTimer(id, false);
}

export function clearInterval(id) {
    clearTimer(id, false);
}

export function clearImmediate(id) {
    clearTimer(id, true);
}