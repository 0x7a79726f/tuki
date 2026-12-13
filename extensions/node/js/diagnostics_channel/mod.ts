import { primordials } from 'tuki:core/primordials';
const { Map, MapPrototypeGet, MapPrototypeSet, ReflectApply } = primordials;

// Intentionally retain no subscribers or bound stores.
export class Channel {
    constructor(readonly name: string | symbol) {}
    get hasSubscribers(): boolean {
        return false;
    }
    subscribe(_listener: Function): void {}
    unsubscribe(_listener: Function): boolean {
        return false;
    }
    publish(_message: unknown): void {}
    bindStore(_store: unknown, _transform?: Function): void {}
    unbindStore(_store: unknown): boolean {
        return false;
    }
    runStores<T>(
        _context: unknown,
        fn: (...args: any[]) => T,
        thisArg?: unknown,
        ...args: any[]
    ): T {
        return ReflectApply(fn, thisArg, args);
    }
}
const channels = new Map<string | symbol, Channel>();
export function channel(name: string | symbol): Channel {
    let result = MapPrototypeGet(channels, name);
    if (result === undefined) {
        result = new Channel(name);
        MapPrototypeSet(channels, name, result);
    }
    return result;
}
export function hasSubscribers(_name: string | symbol): boolean {
    return false;
}
export function subscribe(_name: string | symbol, _listener: Function): void {}
export function unsubscribe(_name: string | symbol, _listener: Function): boolean {
    return false;
}

type TraceChannels = {
    start: Channel;
    end: Channel;
    asyncStart: Channel;
    asyncEnd: Channel;
    error: Channel;
};
class TracingChannel {
    readonly start: Channel;
    readonly end: Channel;
    readonly asyncStart: Channel;
    readonly asyncEnd: Channel;
    readonly error: Channel;
    constructor(name: string | TraceChannels) {
        const resolve = (part: keyof TraceChannels): Channel =>
            typeof name === 'string' ? channel('tracing:' + name + ':' + part) : name[part];
        this.start = resolve('start');
        this.end = resolve('end');
        this.asyncStart = resolve('asyncStart');
        this.asyncEnd = resolve('asyncEnd');
        this.error = resolve('error');
    }
    get hasSubscribers(): boolean {
        return false;
    }
    subscribe(_handlers: Partial<Record<keyof TraceChannels, Function>>): void {}
    unsubscribe(_handlers: Partial<Record<keyof TraceChannels, Function>>): boolean {
        return false;
    }
    traceSync<T>(fn: (...args: any[]) => T, _context = {}, thisArg?: unknown, ...args: any[]): T {
        return ReflectApply(fn, thisArg, args);
    }
    tracePromise<T>(
        fn: (...args: any[]) => T,
        _context = {},
        thisArg?: unknown,
        ...args: any[]
    ): T {
        return ReflectApply(fn, thisArg, args);
    }
    traceCallback<T>(
        fn: (...args: any[]) => T,
        _position = -1,
        _context = {},
        thisArg?: unknown,
        ...args: any[]
    ): T {
        return ReflectApply(fn, thisArg, args);
    }
}
export function tracingChannel(name: string | TraceChannels): TracingChannel {
    return new TracingChannel(name);
}
export default { Channel, channel, hasSubscribers, subscribe, unsubscribe, tracingChannel };
