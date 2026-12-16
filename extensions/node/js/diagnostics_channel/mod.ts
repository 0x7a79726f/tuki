import { primordials } from 'tuki:core/primordials';
import { invalidArgType } from 'tuki:node/errors';
import { commonjsBuiltin } from 'tuki:core/ops';

const {
    Map,
    WeakRef,
    WeakRefPrototypeDeref,
    FinalizationRegistry,
    FinalizationRegistryPrototypeRegister,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapPrototypeGetSize,
    MapIteratorPrototypeNext,
    ArrayPrototypeAt,
    ArrayPrototypeIndexOf,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeSplice,
    ReflectApply,
    ObjectCreate,
    ObjectDefineProperty,
    PromiseResolve,
    PromiseReject,
    PromisePrototypeThen,
} = primordials;

type Name = string | symbol;
type Listener = (message: any, name: Name) => void;
type Store = { run<T>(value: any, callback: () => T): T };
type Transform = (message: any) => any;

const channels = new Map<Name, WeakRef<Channel>>();
const active = new Map<Name, Channel>();
const finalizers = FinalizationRegistry
    ? new FinalizationRegistry<Name>((name) => {
          const ref = MapPrototypeGet(channels, name);
          if (ref && !WeakRefPrototypeDeref(ref)) MapPrototypeDelete(channels, name);
      })
    : undefined;

function lookup(name: Name): Channel | undefined {
    const ref = MapPrototypeGet(channels, name);
    return ref && WeakRefPrototypeDeref(ref);
}

function report(error: unknown): void {
    // The global console loads this module at startup, before anything needs the process.
    const { nextTick } = commonjsBuiltin('node:process') as typeof import('node:process');

    nextTick(() => {
        throw error;
    });
}

function validateListener(value: unknown, name: string): asserts value is Listener {
    if (typeof value !== 'function') throw invalidArgType(name, 'of type function', value);
}

export class Channel {
    #subscribers: Listener[] | undefined;
    #stores: Map<Store, Transform | undefined> | undefined;

    constructor(readonly name: Name) {
        MapPrototypeSet(channels, name, new WeakRef(this));
        MapPrototypeDelete(active, name);
        if (finalizers) FinalizationRegistryPrototypeRegister(finalizers, this, name);
    }

    #retain(): void {
        if (lookup(this.name) === this) MapPrototypeSet(active, this.name, this);
    }

    #release(): void {
        if (!this.hasSubscribers && MapPrototypeGet(active, this.name) === this) {
            MapPrototypeDelete(active, this.name);
        }
    }

    get hasSubscribers(): boolean {
        return !!this.#subscribers?.length || !!(this.#stores && MapPrototypeGetSize(this.#stores));
    }

    subscribe(listener: Listener): void {
        validateListener(listener, 'subscription');
        const subscribers = this.#subscribers ? ArrayPrototypeSlice(this.#subscribers) : [];
        ArrayPrototypePush(subscribers, listener);
        this.#subscribers = subscribers;
        this.#retain();
    }

    unsubscribe(listener: Listener): boolean {
        if (!this.#subscribers) return false;
        const index = ArrayPrototypeIndexOf(this.#subscribers, listener);
        if (index === -1) return false;
        const subscribers = ArrayPrototypeSlice(this.#subscribers);
        ArrayPrototypeSplice(subscribers, index, 1);
        this.#subscribers = subscribers.length ? subscribers : undefined;
        this.#release();
        return true;
    }

    publish(message: unknown): void {
        const subscribers = this.#subscribers;
        if (!subscribers) return;
        for (let i = 0; i < subscribers.length; i++) {
            try {
                ReflectApply(subscribers[i], undefined, [message, this.name]);
            } catch (error) {
                report(error);
            }
        }
    }

    bindStore(store: Store, transform?: Transform): void {
        if (!this.#stores) this.#stores = new Map();
        MapPrototypeSet(this.#stores, store, transform);
        this.#retain();
    }

    unbindStore(store: Store): boolean {
        if (!this.#stores || !MapPrototypeDelete(this.#stores, store)) return false;
        if (!MapPrototypeGetSize(this.#stores)) this.#stores = undefined;
        this.#release();
        return true;
    }

    runStores<T>(
        context: unknown,
        fn: (...args: any[]) => T,
        thisArg?: unknown,
        ...args: any[]
    ): T {
        if (!this.hasSubscribers) return ReflectApply(fn, thisArg, args);
        let run = () => {
            this.publish(context);
            return ReflectApply(fn, thisArg, args);
        };
        if (this.#stores) {
            const entries = MapPrototypeEntries(this.#stores);
            for (
                let entry = MapIteratorPrototypeNext(entries);
                !entry.done;
                entry = MapIteratorPrototypeNext(entries)
            ) {
                const store = entry.value[0];
                const transform = entry.value[1];
                const next = run;
                run = () => {
                    let value = context;
                    try {
                        if (transform !== undefined)
                            value = ReflectApply(transform, undefined, [context]);
                    } catch (error) {
                        report(error);
                        return next();
                    }
                    return store.run(value, next);
                };
            }
        }
        return run();
    }
}

export function channel(name: Name): Channel {
    if (typeof name !== 'string' && typeof name !== 'symbol') {
        throw invalidArgType('channel', 'one of type string or symbol', name);
    }
    return lookup(name) ?? new Channel(name);
}

export function hasSubscribers(name: Name): boolean {
    return lookup(name)?.hasSubscribers ?? false;
}

export function subscribe(name: Name, listener: Listener): void {
    channel(name).subscribe(listener);
}

export function unsubscribe(name: Name, listener: Listener): boolean {
    return channel(name).unsubscribe(listener);
}

type TraceChannels = {
    start: Channel;
    end: Channel;
    asyncStart: Channel;
    asyncEnd: Channel;
    error: Channel;
};
type Handlers = Partial<Record<keyof TraceChannels, Listener>>;
type TraceContext = { result?: unknown; error?: unknown; [key: string]: unknown };
const phases = ['start', 'end', 'asyncStart', 'asyncEnd', 'error'] as const;

class TracingChannel {
    declare readonly start: Channel;
    declare readonly end: Channel;
    declare readonly asyncStart: Channel;
    declare readonly asyncEnd: Channel;
    declare readonly error: Channel;

    constructor(name: string | TraceChannels) {
        if (typeof name !== 'string' && (typeof name !== 'object' || name === null)) {
            throw invalidArgType('nameOrChannels', 'one of type string or object', name);
        }
        for (let i = 0; i < phases.length; i++) {
            const phase = phases[i];
            const ch =
                typeof name === 'string' ? channel('tracing:' + name + ':' + phase) : name[phase];
            if (!(ch instanceof Channel))
                throw invalidArgType('nameOrChannels.' + phase, 'an instance of Channel', ch);
            const descriptor = { __proto__: null, value: ch };
            ObjectDefineProperty(this, phase, descriptor);
        }
    }

    get hasSubscribers(): boolean {
        return (
            this.start.hasSubscribers ||
            this.end.hasSubscribers ||
            this.asyncStart.hasSubscribers ||
            this.asyncEnd.hasSubscribers ||
            this.error.hasSubscribers
        );
    }

    subscribe(handlers: Handlers): void {
        for (let i = 0; i < phases.length; i++) {
            const phase = phases[i];
            if (handlers[phase]) this[phase].subscribe(handlers[phase]);
        }
    }

    unsubscribe(handlers: Handlers): boolean {
        let removed = true;
        for (let i = 0; i < phases.length; i++) {
            const phase = phases[i];
            if (handlers[phase] && !this[phase].unsubscribe(handlers[phase])) removed = false;
        }
        return removed;
    }

    traceSync<T>(
        fn: (...args: any[]) => T,
        context: TraceContext = ObjectCreate(null),
        thisArg?: unknown,
        ...args: any[]
    ): T {
        if (!this.hasSubscribers) return ReflectApply(fn, thisArg, args);
        return this.start.runStores(context, () => {
            try {
                const result = ReflectApply(fn, thisArg, args);
                context.result = result;
                return result;
            } catch (error) {
                context.error = error;
                this.error.publish(context);
                throw error;
            } finally {
                this.end.publish(context);
            }
        });
    }

    tracePromise<T>(
        fn: (...args: any[]) => T,
        context: TraceContext = ObjectCreate(null),
        thisArg?: unknown,
        ...args: any[]
    ): T {
        if (!this.hasSubscribers) return ReflectApply(fn, thisArg, args);
        return this.start.runStores(context, () => {
            try {
                const promise = PromiseResolve(ReflectApply(fn, thisArg, args));
                return PromisePrototypeThen(
                    promise,
                    (result) => {
                        context.result = result;
                        this.asyncStart.publish(context);
                        this.asyncEnd.publish(context);
                        return result;
                    },
                    (error) => {
                        context.error = error;
                        this.error.publish(context);
                        this.asyncStart.publish(context);
                        this.asyncEnd.publish(context);
                        return PromiseReject(error);
                    },
                );
            } catch (error) {
                context.error = error;
                this.error.publish(context);
                throw error;
            } finally {
                this.end.publish(context);
            }
        });
    }

    traceCallback<T>(
        fn: (...args: any[]) => T,
        position = -1,
        context: TraceContext = ObjectCreate(null),
        thisArg?: unknown,
        ...args: any[]
    ): T {
        if (!this.hasSubscribers) return ReflectApply(fn, thisArg, args);
        const callback = ArrayPrototypeAt(args, position);
        validateListener(callback, 'callback');
        const trace = this;
        ArrayPrototypeSplice(args, position, 1, function (this: unknown, ...callbackArgs: any[]) {
            if (callbackArgs[0]) {
                context.error = callbackArgs[0];
                trace.error.publish(context);
            } else {
                context.result = callbackArgs[1];
            }
            // Like Node, the wrapper discards the callback's return value.
            trace.asyncStart.runStores(context, () => {
                try {
                    return ReflectApply(callback, this, callbackArgs);
                } finally {
                    trace.asyncEnd.publish(context);
                }
            });
        });
        return this.start.runStores(context, () => {
            try {
                return ReflectApply(fn, thisArg, args);
            } catch (error) {
                context.error = error;
                this.error.publish(context);
                throw error;
            } finally {
                this.end.publish(context);
            }
        });
    }
}

export function tracingChannel(name: string | TraceChannels): TracingChannel {
    return new TracingChannel(name);
}

export default { Channel, channel, hasSubscribers, subscribe, unsubscribe, tracingChannel };
