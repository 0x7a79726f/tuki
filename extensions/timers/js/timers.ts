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
    NumberIsNaN,
    SymbolDispose,
    NumberIsInteger,
    MathTrunc,
    SymbolToPrimitive,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
} = primordials;

const MAX_DELAY = 2_147_483_647;
const MAX_ID = 0xffffffff;
let warnedNegative = false;
let warnedNaN = false;

function warn(message, name) {
    // Timers may be embedded without the Node extension.
    const process = globalThis.process;
    const emit = process?.emitWarning;
    if (typeof emit === 'function') ReflectApply(emit, process, [message, name]);
}

function normalizeDelay(delay) {
    delay *= 1;
    if (delay >= 1 && delay <= MAX_DELAY) return MathTrunc(delay);
    const suffix = '\nTimeout duration was set to 1.';
    if (delay > MAX_DELAY) {
        warn(
            delay + ' does not fit into a 32-bit signed integer.' + suffix,
            'TimeoutOverflowWarning',
        );
    } else if (delay < 0 && !warnedNegative) {
        warnedNegative = true;
        warn(delay + ' is a negative number.' + suffix, 'TimeoutNegativeWarning');
    } else if (NumberIsNaN(delay) && !warnedNaN) {
        warnedNaN = true;
        warn(delay + ' is not a number.' + suffix, 'TimeoutNaNWarning');
    }
    return 1;
}

function validateCallback(callback) {
    if (typeof callback !== 'function') {
        const error: TypeError & { code?: string } = new TypeError(
            'The "callback" argument must be of type function',
        );
        error.code = 'ERR_INVALID_ARG_TYPE';
        throw error;
    }
}

function numericId(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    const id = Number(value);
    return NumberIsInteger(id) && id > 0 && id <= MAX_ID ? id : undefined;
}

// Timeout remembers its reference preference even after cancellation, matching Node.
// Immediate's reference status instead describes the pending native task.
// Only active timers are indexed. Completed handles retain their callback
// through the JS object, not a permanent native root.
const activeTimeouts = new Map<number, Timeout>();
const activeImmediates = new Map<number, Immediate>();

class Timeout {
    #id: number;
    #referenced = true;
    #run: () => void;
    #start: unknown = 0;
    #generation = 0;
    #nativeRepeat: boolean;
    #nativeDelay: number;

    _destroyed = false;
    _idleTimeout: number;
    _repeat: number | null;
    _onTimeout: ((...args: any[]) => void) | null;
    _timerArgs: any[];

    constructor(callback, delay: number, repeat: boolean, args: any[]) {
        this._onTimeout = callback;
        this._timerArgs = args;
        this._idleTimeout = delay;
        this._repeat = repeat ? delay : null;
        this.#nativeRepeat = repeat;
        this.#nativeDelay = delay;
        this.#run = () => {
            const generation = this.#generation;
            if (this.#nativeRepeat) this.#start = timerStart(this.#id);
            try {
                if (this._onTimeout !== null && this._idleTimeout >= 0) {
                    ReflectApply(this._onTimeout, this, this._timerArgs);
                }
            } finally {
                // Explicit refresh or cancellation has already updated the native task.
                if (generation === this.#generation) {
                    if (this._onTimeout === null || this._idleTimeout < 0) {
                        this.#cancel();
                    } else if (this._repeat) {
                        const delay = normalizeDelay(this._repeat);
                        if (!this.#nativeRepeat || this.#nativeDelay !== delay) {
                            this._idleTimeout = delay;
                            this.#arm(delay, true);
                        }
                    } else {
                        if (this.#nativeRepeat) cancelTimer(this.#id, false);
                        MapPrototypeDelete(activeTimeouts, this.#id);
                        this._destroyed = true;
                    }
                }
            }
        };
        this.#id = scheduleTimer(this.#run, delay, repeat);
        this.#start = timerStart(this.#id);
        MapPrototypeSet(activeTimeouts, this.#id, this);
    }

    #arm(delay: number, repeat: boolean) {
        refreshTimer(this.#id, this.#run, delay, repeat, this.#referenced);
        this.#generation++;
        this.#nativeDelay = delay;
        this.#nativeRepeat = repeat;
        this.#start = timerStart(this.#id);
        this._destroyed = false;
        MapPrototypeSet(activeTimeouts, this.#id, this);
    }

    refresh(): this {
        if (this._onTimeout !== null && this._idleTimeout >= 0) {
            this.#arm(normalizeDelay(this._idleTimeout), !!this._repeat);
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

    #cancel() {
        cancelTimer(this.#id, false);
        MapPrototypeDelete(activeTimeouts, this.#id);
        this.#generation++;
        this._onTimeout = null;
        this._idleTimeout = -1;
        this._destroyed = true;
    }

    static cancel(value: unknown): void {
        if (typeof value === 'object' && value !== null && #id in value) {
            (value as Timeout).#cancel();
            return;
        }
        const id = numericId(value);
        if (id !== undefined) {
            const handle = MapPrototypeGet(activeTimeouts, id);
            if (handle !== undefined) handle.#cancel();
        }
    }

    close(): this {
        this.#cancel();
        return this;
    }

    [SymbolDispose](): void {
        this.#cancel();
    }

    ref(): this {
        if (typeof this === 'object' && this !== null && #id in this && !this.#referenced) {
            setTimerReferenced(this.#id, true);
            this.#referenced = true;
        }
        return this;
    }

    unref(): this {
        if (typeof this === 'object' && this !== null && #id in this && this.#referenced) {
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
    _destroyed = false;
    _onImmediate: ((...args: any[]) => void) | null;
    _argv: any[];

    constructor(callback, args: any[]) {
        this._onImmediate = callback;
        this._argv = args;
        this.#id = scheduleImmediate(() => {
            MapPrototypeDelete(activeImmediates, this.#id);
            this._destroyed = true;
            try {
                if (this._onImmediate !== null) ReflectApply(this._onImmediate, this, this._argv);
            } finally {
                this._onImmediate = null;
            }
        });
        MapPrototypeSet(activeImmediates, this.#id, this);
    }

    #cancel() {
        cancelTimer(this.#id, true);
        MapPrototypeDelete(activeImmediates, this.#id);
        this._destroyed = true;
        this._onImmediate = null;
    }

    static cancel(value: unknown): void {
        if (typeof value === 'object' && value !== null && #id in value) {
            (value as Immediate).#cancel();
            return;
        }
        const id = numericId(value);
        if (id !== undefined) {
            const handle = MapPrototypeGet(activeImmediates, id);
            if (handle !== undefined) handle.#cancel();
        }
    }

    [SymbolDispose](): void {
        this.#cancel();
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

export function setTimeout(callback, delay = 1, ...args): Timeout {
    validateCallback(callback);
    return new Timeout(callback, normalizeDelay(delay), false, args);
}

export function setInterval(callback, delay = 1, ...args): Timeout {
    validateCallback(callback);
    return new Timeout(callback, normalizeDelay(delay), true, args);
}

export function setImmediate(callback, ...args): Immediate {
    validateCallback(callback);
    return new Immediate(callback, args);
}

export function clearTimeout(id) {
    Timeout.cancel(id);
}

export function clearInterval(id) {
    Timeout.cancel(id);
}

export function clearImmediate(id) {
    Immediate.cancel(id);
}
