import {
    scheduleTimer,
    refreshTimer,
    scheduleImmediate,
    cancelTimer,
    setTimerReferenced,
    setTimerStart,
    timerHasRef,
    timerStart,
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
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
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
// Only active timers are indexed. Completed handles retain their callback
// through the JS object, not a permanent native root.
const activeTimeouts = new Map<number, Timeout>();

class Timeout {
    #id: number;
    #referenced = true;
    #callback: (() => void) | undefined;
    #run: () => void;
    #delay: number;
    #repeat: boolean;
    #start: unknown = 0;

    constructor(callback: () => void, delay: number, repeat: boolean) {
        this.#callback = callback;
        this.#delay = delay;
        this.#repeat = repeat;
        this.#run = () => {
            if (this.#repeat) {
                // The interval was rearmed natively before this callback.
                this.#start = timerStart(this.#id);
            } else {
                MapPrototypeDelete(activeTimeouts, this.#id);
            }
            const callback = this.#callback;
            if (callback !== undefined) ReflectApply(callback, global, []);
        };
        this.#id = scheduleTimer(this.#run, delay, repeat);
        this.#start = timerStart(this.#id);
        MapPrototypeSet(activeTimeouts, this.#id, this);
    }

    refresh(): this {
        if (this.#callback !== undefined) {
            refreshTimer(this.#id, this.#run, this.#delay, this.#repeat, this.#referenced);
            this.#start = timerStart(this.#id);
            MapPrototypeSet(activeTimeouts, this.#id, this);
        }
        return this;
    }

    // Node's loop time in milliseconds when the timer was armed. A timer runs once loop
    // time reaches `_idleStart` plus its delay, so assigning it moves the deadline.
    // Next.js copies it between timers so that they run in the same timers phase.
    get _idleStart(): unknown {
        return this.#start;
    }

    set _idleStart(value: unknown) {
        this.#start = value;

        if (typeof value === 'number') {
            setTimerStart(this.#id, value);
        }
    }

    static cancel(value: unknown): void {
        const handle =
            typeof value === 'object' && value !== null && #id in value
                ? (value as Timeout)
                : MapPrototypeGet(activeTimeouts, Number(value));
        if (handle !== undefined) {
            cancelTimer(handle.#id, false);
            MapPrototypeDelete(activeTimeouts, handle.#id);
            handle.#callback = undefined;
        }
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
    return new Timeout(wrapCallback(callback, args), normalizeDelay(delay), false);
}

export function setInterval(callback, delay = 1, ...args): Timeout {
    return new Timeout(wrapCallback(callback, args), normalizeDelay(delay), true);
}

export function setImmediate(callback, ...args): Immediate {
    return new Immediate(scheduleImmediate(wrapCallback(callback, args)));
}

export function clearTimeout(id) {
    Timeout.cancel(id);
}

export function clearInterval(id) {
    Timeout.cancel(id);
}

export function clearImmediate(id) {
    clearTimer(id, true);
}
