import {
    scheduleTimer,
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

const MAX_DELAY = 2_147_483_647;

export function setTimeout(callback, delay = 0, ...args) {
    if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
    }

    delay = Number(delay);

    if (
        !NumberIsFinite(delay) ||
        delay < 1 ||
        delay > MAX_DELAY
    ) {
        delay = 1;
    }

    delay = MathTrunc(delay);

    return scheduleTimer(() => {
        ReflectApply(callback, globalThis, args);
    }, delay);
}

export function clearTimeout(id) {
    id = Number(id);

    if (
        NumberIsInteger(id) &&
        id > 0 &&
        id <= 0xffffffff
    ) {
        cancelTimer(id);
    }
}