// Frame updates copy the map. disable() alone removes a store from the current shared frame.
import { getAsyncContext, setAsyncContext } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const {
    Map,
    MapPrototypeGet,
    MapPrototypeHas,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    ReflectApply,
} = primordials;

export type Context = Map<object, unknown> | undefined;

export function capture(): Context {
    return getAsyncContext() as Context;
}

export function install(context: Context): void {
    setAsyncContext(context);
}

export function get(context: Context, key: object): unknown {
    return context === undefined ? undefined : MapPrototypeGet(context, key);
}

export function has(context: Context, key: object): boolean {
    return context !== undefined && MapPrototypeHas(context, key);
}

function copy(context: Context): Map<object, unknown> {
    const result: Map<object, unknown> = new Map();
    if (context !== undefined) {
        const iterator = MapPrototypeEntries(context);
        while (true) {
            const entry = MapIteratorPrototypeNext(iterator);
            if (entry.done) break;
            MapPrototypeSet(result, entry.value[0], entry.value[1]);
        }
    }
    return result;
}

export function withValue(context: Context, key: object, value: unknown): Context {
    const next = copy(context);
    MapPrototypeSet(next, key, value);
    return next;
}

export function disable(context: Context, key: object): void {
    if (context !== undefined) MapPrototypeDelete(context, key);
}

export function inContext<T>(
    context: Context,
    callback: Function,
    receiver: unknown,
    args: unknown[],
): T {
    const previous = capture();
    install(context);
    try {
        return ReflectApply(callback, receiver, args);
    } finally {
        install(previous);
    }
}
