// Port of Node's lib/internal/test_runner/mock/mock_timers.js.

import { primordials } from 'tuki:core/primordials';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateNumber,
    validateUint32,
} from 'tuki:node/errors';
import nodeTimers from 'node:timers';
import nodeTimersPromises from 'node:timers/promises';

const {
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    DatePrototypeToString,
    FunctionPrototypeToString,
    SymbolDispose,
    Error,
    Symbol,
    ArrayIsArray,
    ArrayPrototypeIncludes,
    ArrayPrototypeIndexOf,
    ArrayPrototypeShift,
    ArrayPrototypeSplice,
    DatePrototypeGetTime,
    FunctionPrototypeBind,
    NumberIsNaN,
    ObjectDefineProperties,
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectGetOwnPropertyDescriptors,
    ObjectSetPrototypeOf,
    PromiseWithResolvers,
    ReflectApply,
} = primordials;

const NativeAbortController = AbortController;
const NativeAbortSignal = AbortSignal;
const TIMEOUT_MAX = 2 ** 31 - 1;
const kInitialEpoch = 0;
const kImmediateDelay = -1;

const SUPPORTED_APIS = [
    'setTimeout',
    'setInterval',
    'setImmediate',
    'Date',
    'scheduler.wait',
    'AbortSignal.timeout',
];

type Clear = (timer: Timeout) => void;

class Timeout {
    id: number;
    callback: Function;
    runAt: number;
    interval: number | undefined;
    args: unknown[];
    queued = false;
    #clear: Clear;

    constructor(
        id: number,
        callback: Function,
        runAt: number,
        interval: number | undefined,
        args: unknown[],
        clear: Clear,
    ) {
        this.id = id;
        this.callback = callback;
        this.runAt = runAt;
        this.interval = interval;
        this.args = args;
        this.#clear = clear;
    }

    hasRef() {
        return true;
    }

    ref() {
        return this;
    }

    unref() {
        return this;
    }

    refresh() {
        return this;
    }

    close() {
        this.#clear(this);
        return this;
    }

    [SymbolDispose]() {
        this.#clear(this);
    }
}

function runsBefore(a: Timeout, b: Timeout) {
    return a.runAt < b.runAt || (a.runAt === b.runAt && a.id < b.id);
}

// Timers ordered by due time, then creation order. Mocked timer counts stay small, so a
// sorted array keeps removal and the latest-timer lookup simple.
class TimerQueue {
    #timers: Timeout[] = [];

    insert(timer: Timeout) {
        let low = 0;
        let high = this.#timers.length;

        while (low < high) {
            const middle = (low + high) >>> 1;

            if (runsBefore(this.#timers[middle], timer)) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        ArrayPrototypeSplice(this.#timers, low, 0, timer);
        timer.queued = true;
    }

    peek(): Timeout | undefined {
        return this.#timers[0];
    }

    peekLast(): Timeout | undefined {
        return this.#timers[this.#timers.length - 1];
    }

    remove(timer: Timeout) {
        const index = ArrayPrototypeIndexOf(this.#timers, timer);

        if (index !== -1) {
            ArrayPrototypeSplice(this.#timers, index, 1);
        }

        timer.queued = false;
    }

    clear() {
        while (this.#timers.length > 0) {
            ArrayPrototypeShift(this.#timers)!.queued = false;
        }
    }
}

function abortError(signal: AbortSignal) {
    const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted') as Error & {
        cause: unknown;
    };

    error.name = 'AbortError';
    error.cause = signal.reason;

    return error;
}

function validateAbortSignal(signal: unknown, name: string): asserts signal is AbortSignal {
    if (
        signal !== undefined &&
        (signal === null || typeof signal !== 'object' || !('aborted' in signal))
    ) {
        throw invalidArgType(name, 'an instance of AbortSignal', signal);
    }
}

function validateStringArray(value: unknown, name: string): asserts value is string[] {
    if (!ArrayIsArray(value)) {
        throw invalidArgType(name, 'an instance of Array', value);
    }

    for (let index = 0; index < value.length; index++) {
        if (typeof value[index] !== 'string') {
            throw invalidArgType(`${name}[${index}]`, 'of type string', value[index]);
        }
    }
}

function invalidState(message: string) {
    return codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${message}`);
}

function onAbort(signal: AbortSignal, listener: () => void) {
    signal.addEventListener('abort', listener, { once: true });

    return () => signal.removeEventListener('abort', listener);
}

type TimerOptions = { signal?: AbortSignal } | undefined;

let kMock: symbol | undefined;

export class MockTimers {
    #realDescriptors = new Map<object, Map<string, PropertyDescriptor | undefined>>();
    #realSchedulerWait: Function | undefined;
    #nativeDateDescriptor: PropertyDescriptor | undefined;
    #timersInContext: string[] = [];
    #isEnabled = false;
    #currentTimer = 1;
    #now = kInitialEpoch;
    #executionQueue = new TimerQueue();
    #setTimeout = FunctionPrototypeBind(this.#createTimer, this, false);
    #clearTimeout = FunctionPrototypeBind(this.#clearTimer, this);
    #setInterval = FunctionPrototypeBind(this.#createTimer, this, true);
    #clearInterval = FunctionPrototypeBind(this.#clearTimer, this);
    #clearImmediate = FunctionPrototypeBind(this.#clearTimer, this);

    #store(target: object, names: string[]) {
        let saved = MapPrototypeGet(this.#realDescriptors, target);

        if (saved === undefined) {
            saved = new Map();
            MapPrototypeSet(this.#realDescriptors, target, saved);
        }

        for (let index = 0; index < names.length; index++) {
            MapPrototypeSet(
                saved,
                names[index],
                ObjectGetOwnPropertyDescriptor(target, names[index]),
            );
        }
    }

    #restore(target: object, names: string[]) {
        const saved = MapPrototypeGet(this.#realDescriptors, target);

        for (let index = 0; index < names.length; index++) {
            const descriptor =
                saved === undefined ? undefined : MapPrototypeGet(saved, names[index]);

            if (descriptor !== undefined) {
                ObjectDefineProperty(target, names[index], descriptor);
            }
        }
    }

    #replace(target: object, values: Record<string, unknown>) {
        const names = primordials.ObjectKeys(values);

        this.#store(target, names);

        for (let index = 0; index < names.length; index++) {
            (target as Record<string, unknown>)[names[index]] = values[names[index]];
        }
    }

    #createTimer(isInterval: boolean, callback: Function, delay: number, ...args: unknown[]) {
        if (delay > TIMEOUT_MAX) {
            delay = 1;
        }

        const timer = new Timeout(
            this.#currentTimer++,
            callback,
            this.#now + delay,
            isInterval ? delay : undefined,
            args,
            this.#clearTimeout,
        );

        this.#executionQueue.insert(timer);

        return timer;
    }

    #clearTimer(timer: unknown) {
        if (timer instanceof Timeout && timer.queued) {
            this.#executionQueue.remove(timer);
            timer.interval = undefined;
        }
    }

    #createDate() {
        kMock ??= Symbol('MockTimers');

        const mockKey = kMock;
        const NativeDate = this.#nativeDateDescriptor!.value as DateConstructor;

        if ((NativeDate as unknown as { isMock?: boolean }).isMock) {
            throw invalidState('Date is already being mocked!');
        }

        const timers = this;

        function MockDate(this: unknown, ...dateArgs: unknown[]) {
            const source = (MockDate as unknown as Record<symbol, MockTimers>)[mockKey];
            const nativeDate = source.#nativeDateDescriptor!.value as DateConstructor;

            if (!new.target) {
                return DatePrototypeToString(new nativeDate(source.#now));
            }

            if (dateArgs.length === 0) {
                return new nativeDate(source.#now);
            }

            return ReflectApply(primordials.ReflectConstruct, undefined, [nativeDate, dateArgs]);
        }

        const { prototype: _prototype, ...dateProps } = ObjectGetOwnPropertyDescriptors(NativeDate);

        ObjectDefineProperties(MockDate, dateProps);

        MockDate.now = function now() {
            return timers.#now;
        };
        MockDate.toString = function toString() {
            return FunctionPrototypeToString(timers.#nativeDateDescriptor!.value);
        };

        ObjectDefineProperties(MockDate, {
            [mockKey]: {
                enumerable: false,
                configurable: false,
                writable: false,
                value: this,
            },
            isMock: {
                enumerable: true,
                configurable: false,
                writable: false,
                value: true,
            },
        });

        MockDate.prototype = NativeDate.prototype;
        MockDate.parse = NativeDate.parse;
        MockDate.UTC = NativeDate.UTC;

        return MockDate;
    }

    async *#setIntervalPromisified(interval: number, result: unknown, options?: TimerOptions) {
        let pending = 0;
        let failure: Error | undefined;
        let wake: (() => void) | undefined;
        let removeAbortListener: (() => void) | undefined;

        const notify = () => {
            const resolve = wake;

            wake = undefined;
            resolve?.();
        };

        if (options?.signal) {
            const signal = options.signal;

            validateAbortSignal(signal, 'options.signal');

            if (signal.aborted) {
                throw abortError(signal);
            }

            removeAbortListener = onAbort(signal, () => {
                failure = abortError(signal);
                notify();
            });
        }

        const timer = this.#createTimer(
            true,
            () => {
                // Like Node's events.on() iterator, stop queuing ticks after an abort.
                if (failure === undefined) {
                    pending++;
                    notify();
                }
            },
            interval,
            options,
        );

        try {
            while (true) {
                if (pending > 0) {
                    pending--;
                    yield result;
                    continue;
                }

                if (failure !== undefined) {
                    throw failure;
                }

                const { promise, resolve } = PromiseWithResolvers<void>();

                wake = resolve;
                await promise;
            }
        } finally {
            removeAbortListener?.();
            this.#clearInterval(timer);
        }
    }

    #setImmediate(callback: Function, ...args: unknown[]) {
        return this.#createTimer(false, callback, kImmediateDelay, ...args);
    }

    async #promisifyTimer(
        timerFn: (callback: Function, delay: number) => Timeout,
        clearFn: (timer: Timeout) => void,
        delay: number,
        result: unknown,
        options: TimerOptions,
    ) {
        const { promise, resolve, reject } = PromiseWithResolvers<void>();
        let removeAbortListener: (() => void) | undefined;

        if (options?.signal) {
            const signal = options.signal;

            validateAbortSignal(signal, 'options.signal');

            if (signal.aborted) {
                throw abortError(signal);
            }

            removeAbortListener = onAbort(signal, () => reject(abortError(signal)));
        }

        const timer = timerFn(resolve, delay);

        try {
            await promise;

            return result;
        } finally {
            removeAbortListener?.();
            clearFn(timer);
        }
    }

    #setImmediatePromisified(result?: unknown, options?: TimerOptions) {
        return this.#promisifyTimer(
            (callback) => this.#setImmediate(callback),
            this.#clearImmediate,
            kImmediateDelay,
            result,
            options,
        );
    }

    #setTimeoutPromisified(delay: number, result?: unknown, options?: TimerOptions) {
        return this.#promisifyTimer(this.#setTimeout, this.#clearTimeout, delay, result, options);
    }

    #assertTimersAreEnabled() {
        if (!this.#isEnabled) {
            throw invalidState(
                'You should enable MockTimers first by calling the .enable function',
            );
        }
    }

    #assertTimeArg(time: number) {
        if (time < 0) {
            throw invalidArgValue('time', 'positive integer', time as never);
        }
    }

    #fake(api: string) {
        switch (api) {
            case 'scheduler.wait':
                this.#realSchedulerWait = nodeTimersPromises.scheduler.wait;
                nodeTimersPromises.scheduler.wait = (delay: number, options?: TimerOptions) =>
                    this.#setTimeoutPromisified(delay, undefined, options);
                break;
            case 'setTimeout':
                this.#replace(globalThis, {
                    setTimeout: this.#setTimeout,
                    clearTimeout: this.#clearTimeout,
                });
                this.#replace(nodeTimers, {
                    setTimeout: this.#setTimeout,
                    clearTimeout: this.#clearTimeout,
                });
                this.#replace(nodeTimersPromises, {
                    setTimeout: FunctionPrototypeBind(this.#setTimeoutPromisified, this),
                });
                break;
            case 'setInterval':
                this.#replace(globalThis, {
                    setInterval: this.#setInterval,
                    clearInterval: this.#clearInterval,
                });
                this.#replace(nodeTimers, {
                    setInterval: this.#setInterval,
                    clearInterval: this.#clearInterval,
                });
                this.#replace(nodeTimersPromises, {
                    setInterval: FunctionPrototypeBind(this.#setIntervalPromisified, this),
                });
                break;
            case 'setImmediate': {
                const setImmediate = FunctionPrototypeBind(this.#setImmediate, this);

                this.#replace(globalThis, {
                    setImmediate,
                    clearImmediate: this.#clearImmediate,
                });
                this.#replace(nodeTimers, {
                    setImmediate,
                    clearImmediate: this.#clearImmediate,
                });
                this.#replace(nodeTimersPromises, {
                    setImmediate: FunctionPrototypeBind(this.#setImmediatePromisified, this),
                });
                break;
            }
            case 'Date':
                this.#nativeDateDescriptor = ObjectSetPrototypeOf(
                    ObjectGetOwnPropertyDescriptor(globalThis, 'Date')!,
                    null,
                );
                (globalThis as Record<string, unknown>).Date = this.#createDate();
                break;
            case 'AbortSignal.timeout': {
                this.#store(NativeAbortSignal, ['timeout']);

                const mockSetTimeout = this.#setTimeout;

                ObjectDefineProperty(NativeAbortSignal, 'timeout', {
                    configurable: true,
                    writable: true,
                    value: function timeout(delay: number) {
                        validateUint32(delay, 'delay');

                        const controller = new NativeAbortController();

                        mockSetTimeout(() => controller.abort(), delay);

                        return controller.signal;
                    },
                });
                break;
            }
        }
    }

    #unfake(api: string) {
        switch (api) {
            case 'scheduler.wait':
                nodeTimersPromises.scheduler.wait = this.#realSchedulerWait as never;
                break;
            case 'setTimeout':
                this.#restore(globalThis, ['setTimeout', 'clearTimeout']);
                this.#restore(nodeTimers, ['setTimeout', 'clearTimeout']);
                this.#restore(nodeTimersPromises, ['setTimeout']);
                break;
            case 'setInterval':
                this.#restore(globalThis, ['setInterval', 'clearInterval']);
                this.#restore(nodeTimers, ['setInterval', 'clearInterval']);
                this.#restore(nodeTimersPromises, ['setInterval']);
                break;
            case 'setImmediate':
                this.#restore(globalThis, ['setImmediate', 'clearImmediate']);
                this.#restore(nodeTimers, ['setImmediate', 'clearImmediate']);
                this.#restore(nodeTimersPromises, ['setImmediate']);
                break;
            case 'Date':
                ObjectDefineProperty(globalThis, 'Date', this.#nativeDateDescriptor!);
                break;
            case 'AbortSignal.timeout':
                this.#restore(NativeAbortSignal, ['timeout']);
                break;
        }
    }

    #toggleEnableTimers(activate: boolean) {
        for (let index = 0; index < this.#timersInContext.length; index++) {
            const api = this.#timersInContext[index];

            if (activate) {
                this.#fake(api);
            } else {
                this.#unfake(api);
            }
        }

        this.#isEnabled = activate;
    }

    tick(time = 1) {
        this.#assertTimersAreEnabled();
        this.#assertTimeArg(time);

        this.#now += time;

        let timer = this.#executionQueue.peek();

        while (timer) {
            if (timer.runAt > this.#now) {
                break;
            }

            ReflectApply(timer.callback, undefined, timer.args);

            // The callback may have cleared this timer or scheduled earlier ones.
            if (timer.queued) {
                this.#executionQueue.remove(timer);
            }

            if (timer.interval !== undefined) {
                timer.runAt += timer.interval;
                this.#executionQueue.insert(timer);
            }

            timer = this.#executionQueue.peek();
        }
    }

    enable(options: { apis?: string[]; now?: number | Date } = { apis: SUPPORTED_APIS, now: 0 }) {
        const internalOptions = { __proto__: null, ...options } as {
            apis?: string[];
            now?: number | Date;
        };

        if (this.#isEnabled) {
            throw invalidState('MockTimers is already enabled!');
        }

        if (NumberIsNaN(internalOptions.now)) {
            throw invalidArgValue(
                'now',
                internalOptions.now as never,
                `epoch must be a positive integer received ${internalOptions.now}`,
            );
        }

        internalOptions.now ||= 0;
        internalOptions.apis ||= SUPPORTED_APIS;

        const apis = internalOptions.apis;

        validateStringArray(apis, 'options.apis');

        for (let index = 0; index < apis.length; index++) {
            if (!ArrayPrototypeIncludes(SUPPORTED_APIS, apis[index])) {
                throw invalidArgValue(
                    'options.apis',
                    apis[index],
                    `option ${apis[index]} is not supported`,
                );
            }
        }

        this.#timersInContext = apis;

        const now = internalOptions.now;

        if (isDate(now)) {
            this.#now = DatePrototypeGetTime(now);
        } else {
            validateNumber(now, 'initialTime');
            this.#assertTimeArg(now);
            this.#now = now;
        }

        this.#toggleEnableTimers(true);
    }

    setTime(time = kInitialEpoch) {
        validateNumber(time, 'time');
        this.#assertTimeArg(time);
        this.#assertTimersAreEnabled();

        this.#now = time;
    }

    [SymbolDispose]() {
        this.reset();
    }

    reset() {
        if (!this.#isEnabled) {
            return;
        }

        this.#toggleEnableTimers(false);
        this.#timersInContext = [];
        this.#now = kInitialEpoch;
        this.#executionQueue.clear();
    }

    runAll() {
        this.#assertTimersAreEnabled();

        const latestTimer = this.#executionQueue.peekLast();

        if (!latestTimer) {
            return;
        }

        this.tick(latestTimer.runAt - this.#now);
    }
}

function isDate(value: unknown): value is Date {
    try {
        DatePrototypeGetTime(value as Date);

        return true;
    } catch {
        return false;
    }
}
