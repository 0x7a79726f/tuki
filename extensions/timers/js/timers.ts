import {
    scheduleTimer,
    scheduleImmediate,
    cancelTimer,
    setTimerReferenced,
    timerHasRef,
} from 'tuki:timers/ops';

import { primordials } from 'tuki:core/primordials';

const {
    ReflectApply,
    TypeError,
    Number,
    NumberIsFinite,
    NumberIsInteger,
    MathTrunc,
    SymbolToPrimitive,
} = primordials;
const global = globalThis;

const MAX_DELAY = 2_147_483_647;
const MAX_ID = 0xffffffff;

function normalizeDelay(delay) {
    delay = Number(delay);

    if (!NumberIsFinite(delay) || delay < 1 || delay > MAX_DELAY) {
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

// Timeout remembers its reference preference even after cancellation, matching Node.
// Immediate's reference status instead describes the pending native task.
class Timeout {
    #id: number;
    #referenced = true;

    constructor(id: number) {
        this.#id = id;
    }

    ref(): this {
        if (!this.#referenced) {
            setTimerReferenced(this.#id, true);
            this.#referenced = true;
        }
        return this;
    }

    unref(): this {
        if (this.#referenced) {
            setTimerReferenced(this.#id, false);
            this.#referenced = false;
        }
        return this;
    }

    hasRef(): boolean {
        return this.#referenced;
    }

    [SymbolToPrimitive](): number {
        return this.#id;
    }
}

class Immediate {
    #id: number;

    constructor(id: number) {
        this.#id = id;
    }

    ref(): this {
        setTimerReferenced(this.#id, true);
        return this;
    }

    unref(): this {
        setTimerReferenced(this.#id, false);
        return this;
    }

    hasRef(): boolean {
        return timerHasRef(this.#id);
    }

    // Preserve Tuki's earlier numeric handle interoperability.
    [SymbolToPrimitive](): number {
        return this.#id;
    }
}

function clearTimer(id, immediate) {
    id = Number(id);

    if (NumberIsInteger(id) && id > 0 && id <= MAX_ID) {
        cancelTimer(id, immediate);
    }
}

export function setTimeout(callback, delay = 1, ...args): Timeout {
    return new Timeout(scheduleTimer(wrapCallback(callback, args), normalizeDelay(delay), false));
}

export function setInterval(callback, delay = 1, ...args): Timeout {
    return new Timeout(scheduleTimer(wrapCallback(callback, args), normalizeDelay(delay), true));
}

export function setImmediate(callback, ...args): Immediate {
    return new Immediate(scheduleImmediate(wrapCallback(callback, args)));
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
