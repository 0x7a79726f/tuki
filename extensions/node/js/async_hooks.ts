// Synchronous compatibility subset. No promise or host-task context propagation.
import { primordials } from 'tuki:core/primordials';
import { invalidArgType } from 'tuki:node/errors';

const {
    ReflectApply,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    MapPrototypeDelete,
} = primordials;

type Callback<T, A extends unknown[]> = (...args: A) => T;
type Context = Map<AsyncLocalStorage<unknown>, unknown>;
let current: Context = new Map();

function validate(fn: unknown): asserts fn is Function {
    if (typeof fn !== 'function') throw invalidArgType('callback', 'of type function', fn);
}

function capture(): Context {
    const result: Context = new Map();
    const iterator = MapPrototypeEntries(current);
    while (true) {
        const entry = MapIteratorPrototypeNext(iterator);
        if (entry.done) return result;
        MapPrototypeSet(result, entry.value[0], entry.value[1]);
    }
}

function inContext<T>(context: Context, callback: Function, receiver: unknown, args: unknown[]): T {
    const previous = current;
    current = context;
    try {
        return ReflectApply(callback, receiver, args);
    } finally {
        current = previous;
    }
}

export class AsyncLocalStorage<T = unknown> {
    getStore(): T | undefined {
        return MapPrototypeGet(current, this as AsyncLocalStorage<unknown>) as T | undefined;
    }

    run<R, A extends unknown[]>(store: T, callback: Callback<R, A>, ...args: A): R {
        validate(callback);
        const context = capture();
        MapPrototypeSet(context, this as AsyncLocalStorage<unknown>, store);
        return inContext<R>(context, callback, undefined, args);
    }

    exit<R, A extends unknown[]>(callback: Callback<R, A>, ...args: A): R {
        validate(callback);
        const context = capture();
        MapPrototypeDelete(context, this as AsyncLocalStorage<unknown>);
        return inContext<R>(context, callback, undefined, args);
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

    // Convenience alias; Node documents snapshot as a static method.
    snapshot() {
        return AsyncLocalStorage.snapshot();
    }
}

export default { AsyncLocalStorage };
