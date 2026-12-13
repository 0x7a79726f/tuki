import { primordials } from 'tuki:core/primordials';
import {
    capture,
    get,
    has,
    install,
    inContext,
    withValue,
    withoutValue,
} from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { invalidArgType } from 'tuki:node/errors';

const { ObjectIs } = primordials;
type Callback<T, A extends unknown[]> = (...args: A) => T;

function validate(fn: unknown): asserts fn is Function {
    if (typeof fn !== 'function') throw invalidArgType('callback', 'of type function', fn);
}

export class AsyncLocalStorage<T = unknown> {
    // Replacing the key invalidates previously captured stores after disable().
    #key: object = {};
    #defaultValue: T | undefined;
    #name: string;

    constructor(options?: { defaultValue?: T; name?: string }) {
        this.#defaultValue = options?.defaultValue;
        this.#name = options?.name ?? '';
    }

    get name(): string {
        return this.#name;
    }

    getStore(): T | undefined {
        const context = capture();
        return has(context, this.#key) ? (get(context, this.#key) as T) : this.#defaultValue;
    }

    run<R, A extends unknown[]>(store: T, callback: Callback<R, A>, ...args: A): R {
        validate(callback);
        const context = capture();
        const next =
            has(context, this.#key) && ObjectIs(get(context, this.#key), store)
                ? context
                : withValue(context, this.#key, store);
        return inContext<R>(next, callback, undefined, args);
    }

    enterWith(store: T): void {
        install(withValue(capture(), this.#key, store));
    }

    disable(): void {
        install(withoutValue(capture(), this.#key));
        this.#key = {};
    }

    exit<R, A extends unknown[]>(callback: Callback<R, A>, ...args: A): R {
        validate(callback);
        return inContext<R>(withoutValue(capture(), this.#key), callback, undefined, args);
    }

    static bind<F extends Function>(fn: F): F {
        validate(fn);
        const context = capture();
        return function bound(this: unknown, ...args: unknown[]) {
            return inContext(context, fn, this, args);
        } as unknown as F;
    }

    static snapshot() {
        const context = capture();
        return function snapshot<R, A extends unknown[]>(fn: Callback<R, A>, ...args: A): R {
            validate(fn);
            return inContext<R>(context, fn, undefined, args);
        };
    }

    // Retain Tuki's existing instance alias.
    snapshot() {
        return AsyncLocalStorage.snapshot();
    }
}

// Context scope only. Async hooks lifecycle and resource ID APIs are not implemented.
export class AsyncResource {
    #context: Context = capture();

    constructor(type: string) {
        if (typeof type !== 'string') throw invalidArgType('type', 'of type string', type);
    }

    runInAsyncScope<R, A extends unknown[]>(fn: Callback<R, A>, thisArg?: unknown, ...args: A): R {
        validate(fn);
        return inContext<R>(this.#context, fn, thisArg, args);
    }

    bind<F extends Function>(fn: F, thisArg?: unknown): F {
        validate(fn);
        const context = this.#context;
        return function bound(this: unknown, ...args: unknown[]) {
            return inContext(context, fn, thisArg === undefined ? this : thisArg, args);
        } as unknown as F;
    }

    static bind<F extends Function>(fn: F, type = 'bound-anonymous-fn', thisArg?: unknown): F {
        return new AsyncResource(type).bind(fn, thisArg);
    }
}

export default { AsyncLocalStorage, AsyncResource };
