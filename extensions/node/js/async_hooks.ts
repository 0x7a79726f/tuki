import { primordials } from 'tuki:core/primordials';
import { capture, get, has, install, inContext, withValue, disable } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { codedError, invalidArgType } from 'tuki:node/errors';

const { ArrayIsArray, ObjectDefineProperty, ObjectIs, ReflectApply, Error } = primordials;
type Callback<T, A extends unknown[]> = (...args: A) => T;

function validate(fn: unknown): asserts fn is Function {
    if (typeof fn !== 'function') throw invalidArgType('callback', 'of type function', fn);
}

function bindContext<F extends Function>(context: Context, fn: F, thisArg?: unknown): F {
    validate(fn);
    const bound = function bound(this: unknown, ...args: unknown[]) {
        return inContext(context, fn, thisArg === undefined ? this : thisArg, args);
    };
    ObjectDefineProperty(bound, 'length', {
        value: fn.length,
        configurable: true,
    });
    return bound as unknown as F;
}

export class AsyncLocalStorage<T = unknown> {
    #key: object = {};
    #defaultValue: T | undefined;
    #name: string;

    constructor(options: { defaultValue?: T; name?: string } = {}) {
        if (options === null || typeof options !== 'object' || ArrayIsArray(options)) {
            throw invalidArgType('options', 'of type object', options);
        }
        this.#defaultValue = options.defaultValue;
        this.#name = options.name === undefined ? '' : `${options.name}`;
    }

    get name(): string {
        return this.#name;
    }

    getStore(): T | undefined {
        const context = capture();
        return has(context, this.#key) ? (get(context, this.#key) as T) : this.#defaultValue;
    }

    run<R, A extends unknown[]>(store: T, callback: Callback<R, A>, ...args: A): R {
        const previous = this.getStore();
        if (ObjectIs(previous, store)) return ReflectApply(callback, null, args);
        this.enterWith(store);
        try {
            return ReflectApply(callback, null, args);
        } finally {
            // Restore this store while retaining changes to other storage instances.
            this.enterWith(previous);
        }
    }

    enterWith(store: T): void {
        install(withValue(capture(), this.#key, store));
    }

    disable(): void {
        // Node 24 invalidates captures of this frame, but preserves older frames.
        disable(capture(), this.#key);
    }

    exit<R, A extends unknown[]>(callback: Callback<R, A>, ...args: A): R {
        return this.run(undefined, callback, ...args);
    }

    static bind<F extends Function>(fn: F): F {
        return bindContext(capture(), fn);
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

    constructor(type: string, options?: unknown) {
        if (typeof type !== 'string') throw invalidArgType('type', 'of type string', type);
        if (options !== undefined) {
            throw codedError(
                Error,
                'ERR_NOT_IMPLEMENTED',
                'AsyncResource options are not supported',
            );
        }
    }

    runInAsyncScope<R, A extends unknown[]>(fn: Callback<R, A>, thisArg?: unknown, ...args: A): R {
        validate(fn);
        return inContext<R>(this.#context, fn, thisArg, args);
    }

    bind<F extends Function>(fn: F, thisArg?: unknown): F {
        return bindContext(this.#context, fn, thisArg);
    }

    static bind<F extends Function>(fn: F, type = 'bound-anonymous-fn', thisArg?: unknown): F {
        return new AsyncResource(type).bind(fn, thisArg);
    }

    emitDestroy(): this {
        return this;
    }
}

export default { AsyncLocalStorage, AsyncResource };
