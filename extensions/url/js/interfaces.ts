import {
    invalidURL,
    nodeCompatibility,
    urlTypeError,
    requiredURLArguments,
    invalidCallback,
} from 'tuki:url/config';
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { defineInterface, illegalInvocation, isObject } from 'tuki:webidl/interfaces';
import {
    paramsEntries,
    paramsGet,
    paramsGetAll,
    paramsHas,
    paramsMutate,
    paramsSize,
    paramsString,
    urlCanParse,
    urlGet,
    urlSnapshot,
    urlMark,
    urlParse,
    urlSet,
} from 'tuki:url/ops';
import type { NativeURL, URLSnapshot } from 'tuki:url/ops';

const {
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectGetPrototypeOf,
    ObjectSetPrototypeOf,
    ReflectApply,
    ReflectDeleteProperty,
    SymbolIterator,
    SymbolToStringTag,
    StringPrototypeSlice,
} = primordials;
const internal = ObjectFreeze({ __proto__: null });
const load = lazyModule<typeof import('tuki:url/private')>('tuki:url/private');
let conversion: (typeof import('tuki:url/private'))['toUSVString'];
let constructParams: (typeof import('tuki:url/private'))['constructParams'];
let domString: (typeof import('tuki:url/private'))['toDOMString'];

function prepare(): void {
    if (conversion === undefined) {
        const helpers = load();

        conversion = helpers.toUSVString;
        constructParams = helpers.constructParams;
        domString = helpers.toDOMString;
    }
}

interface State {
    handle: NativeURL;
    snapshot: URLSnapshot | null;
    href: string | undefined;
    origin: string | undefined;
    // Iteration crosses the native boundary once per mutation, while every next()
    // observes the current list. The cache is private and never returned to callers.
    entries: string[] | null;
}

function entries(state: State): string[] {
    state.entries ??= paramsEntries(state.handle);

    return state.entries;
}

function snapshot(state: State): URLSnapshot {
    state.snapshot ??= urlSnapshot(state.handle);

    return state.snapshot;
}

function href(state: State): string {
    if (state.snapshot !== null) {
        return state.snapshot[0];
    }

    state.href ??= urlGet(state.handle, 'href');

    return state.href;
}

function invalidate(state: State): void {
    state.snapshot = null;
    state.href = undefined;
    state.origin = undefined;
}

let urlState: (value: unknown) => State;
let paramsState: (value: unknown) => State;
export let isURL: (value: unknown) => value is URL;
/** The native list of a URLSearchParams object, or undefined for other values. */
export let searchParamsHandle: (value: unknown) => NativeURL | undefined;

export class URL {
    #state: State;
    #params: URLSearchParams | undefined;

    constructor(url: unknown, base: unknown = undefined) {
        if (url === internal) {
            urlMark(this);
            this.#state = {
                handle: base as NativeURL,
                snapshot: null,
                href: undefined,
                origin: undefined,
                entries: null,
            };
            return;
        }

        prepare();
        requiredURLArguments(arguments.length, 1, 'URL');

        const input = conversion(url, 'URL input');
        const baseURL = base === undefined ? undefined : conversion(base, 'URL base');
        const handle = urlParse(input, baseURL, this);

        if (handle == null) {
            throw invalidURL(input, baseURL);
        }

        this.#state = { handle, snapshot: null, href: undefined, origin: undefined, entries: null };
    }

    static {
        isURL = (value): value is URL => isObject(value) && #state in value;
        urlState = (value) => {
            if (!isURL(value)) {
                throw illegalInvocation('URL');
            }

            return value.#state;
        };
    }

    static canParse(url: unknown, base: unknown = undefined): boolean {
        prepare();
        requiredURLArguments(arguments.length, 1, 'URL.canParse');

        const input = conversion(url, 'URL input');
        const baseURL = base === undefined ? undefined : conversion(base, 'URL base');

        return urlCanParse(input, baseURL);
    }

    static parse(url: unknown, base: unknown = undefined): URL | null {
        prepare();
        requiredURLArguments(arguments.length, 1, 'URL.parse');

        const input = conversion(url, 'URL input');
        const baseURL = base === undefined ? undefined : conversion(base, 'URL base');
        const handle = urlParse(input, baseURL);

        return handle == null ? null : new URL(internal, handle);
    }

    get origin(): string {
        const state = urlState(this);

        state.origin ??= urlGet(state.handle, 'origin');

        return state.origin;
    }

    get searchParams(): URLSearchParams {
        const state = urlState(this);

        this.#params ??= new URLSearchParams(internal, state);

        return this.#params;
    }

    toString(): string {
        return href(urlState(this));
    }

    toJSON(): string {
        return href(urlState(this));
    }

    get href(): string {
        return href(urlState(this));
    }

    set href(value: unknown) {
        const state = urlState(this);

        prepare();
        const original = domString(value, 'URL.href');
        const input = conversion(original, 'URL.href');

        if (!urlCanParse(input)) {
            throw invalidURL(nodeCompatibility ? original : input);
        }

        urlSet(state.handle, 'href', input);
        state.entries = null;
        invalidate(state);
    }

    get protocol(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const protocolEnd = components[1];

        return StringPrototypeSlice(href, 0, protocolEnd);
    }

    set protocol(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'protocol', conversion(value, 'URL.protocol'));
        invalidate(state);
    }

    get username(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const protocolEnd = components[1];
        const usernameEnd = components[2];

        return usernameEnd > protocolEnd + 2
            ? StringPrototypeSlice(href, protocolEnd + 2, usernameEnd)
            : '';
    }

    set username(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'username', conversion(value, 'URL.username'));
        invalidate(state);
    }

    get password(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const usernameEnd = components[2];
        const hostStart = components[3];

        return hostStart > usernameEnd
            ? StringPrototypeSlice(href, usernameEnd + 1, hostStart)
            : '';
    }

    set password(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'password', conversion(value, 'URL.password'));
        invalidate(state);
    }

    get host(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const hostStart = components[3];
        const hostEnd = components[4];
        const pathnameStart = components[5];
        const start = href[hostStart] === '@' ? hostStart + 1 : hostStart;

        return start === hostEnd ? '' : StringPrototypeSlice(href, start, pathnameStart);
    }

    set host(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'host', conversion(value, 'URL.host'));
        invalidate(state);
    }

    get hostname(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const hostStart = components[3];
        const hostEnd = components[4];
        const start = href[hostStart] === '@' ? hostStart + 1 : hostStart;

        return StringPrototypeSlice(href, start, hostEnd);
    }

    set hostname(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'hostname', conversion(value, 'URL.hostname'));
        invalidate(state);
    }

    get port(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const hostEnd = components[4];
        const pathnameStart = components[5];

        return href[hostEnd] === ':' ? StringPrototypeSlice(href, hostEnd + 1, pathnameStart) : '';
    }

    set port(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'port', conversion(value, 'URL.port'));
        invalidate(state);
    }

    get pathname(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const pathnameStart = components[5];
        const searchStart = components[6];
        const hashStart = components[7];
        const end = searchStart < hashStart ? searchStart : hashStart;

        return StringPrototypeSlice(href, pathnameStart, end);
    }

    set pathname(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'pathname', conversion(value, 'URL.pathname'));
        invalidate(state);
    }

    get search(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const searchStart = components[6];
        const hashStart = components[7];

        return hashStart > searchStart + 1
            ? StringPrototypeSlice(href, searchStart, hashStart)
            : '';
    }

    set search(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'search', conversion(value, 'URL.search'));
        state.entries = null;
        invalidate(state);
    }

    get hash(): string {
        const components = snapshot(urlState(this));
        const href = components[0];
        const hashStart = components[7];

        return href.length > hashStart + 1 ? StringPrototypeSlice(href, hashStart) : '';
    }

    set hash(value: unknown) {
        const state = urlState(this);

        prepare();
        urlSet(state.handle, 'hash', conversion(value, 'URL.hash'));
        invalidate(state);
    }
}

export class URLSearchParams {
    #state: State;

    constructor(init: unknown = undefined, state?: State) {
        urlMark(this);
        if (init === internal) {
            this.#state = state;
            return;
        }

        prepare();
        this.#state = {
            handle: constructParams(init),
            snapshot: null,
            href: undefined,
            origin: undefined,
            entries: null,
        };
    }

    static {
        paramsState = (value) => {
            if (!isObject(value) || !(#state in value)) {
                throw nodeCompatibility
                    ? urlTypeError(
                          'Value of \"this\" must be of type URLSearchParams',
                          'ERR_INVALID_THIS',
                      )
                    : illegalInvocation('URLSearchParams');
            }

            return (value as URLSearchParams).#state;
        };
        searchParamsHandle = (value) =>
            isObject(value) && #state in value
                ? (value as URLSearchParams).#state.handle
                : undefined;
    }

    get size(): number {
        return paramsSize(paramsState(this).handle);
    }

    append(name: unknown, value: unknown): void {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 2, 'URLSearchParams.append');

        const key = conversion(name, 'name');
        const item = conversion(value, 'value');

        paramsMutate(state.handle, 'append', key, item);
        state.entries = null;
        invalidate(state);
    }

    delete(name: unknown, value: unknown = undefined): void {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 1, 'URLSearchParams.delete');

        const key = conversion(name, 'name');
        const item = value === undefined ? undefined : conversion(value, 'value');

        paramsMutate(state.handle, 'delete', key, item);
        state.entries = null;
        invalidate(state);
    }

    get(name: unknown): string | null {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 1, 'URLSearchParams.get');

        return paramsGet(state.handle, conversion(name, 'name')) ?? null;
    }

    getAll(name: unknown): string[] {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 1, 'URLSearchParams.getAll');

        return paramsGetAll(state.handle, conversion(name, 'name'));
    }

    has(name: unknown, value: unknown = undefined): boolean {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 1, 'URLSearchParams.has');

        const key = conversion(name, 'name');
        const item = value === undefined ? undefined : conversion(value, 'value');

        return paramsHas(state.handle, key, item);
    }

    set(name: unknown, value: unknown): void {
        const state = paramsState(this);

        prepare();
        requiredURLArguments(arguments.length, 2, 'URLSearchParams.set');

        const key = conversion(name, 'name');
        const item = conversion(value, 'value');

        paramsMutate(state.handle, 'set', key, item);
        state.entries = null;
        invalidate(state);
    }

    sort(): void {
        const state = paramsState(this);

        paramsMutate(state.handle, 'sort', '');
        state.entries = null;
        invalidate(state);
    }

    toString(): string {
        return paramsString(paramsState(this).handle);
    }

    entries(): IterableIterator<[string, string]> {
        return new URLSearchParamsIterator(paramsState(this), 'entries');
    }

    keys(): IterableIterator<string> {
        return new URLSearchParamsIterator(paramsState(this), 'keys');
    }

    values(): IterableIterator<string> {
        return new URLSearchParamsIterator(paramsState(this), 'values');
    }

    forEach(callback: unknown, thisArg: unknown = undefined): void {
        const state = paramsState(this);

        if (!nodeCompatibility) {
            requiredURLArguments(arguments.length, 1, 'URLSearchParams.forEach');
        }

        if (typeof callback !== 'function') {
            throw invalidCallback(callback);
        }

        let index = 0;

        while (true) {
            const list = entries(state);

            if (index >= list.length) {
                return;
            }

            const key = list[index++];
            const value = list[index++];

            ReflectApply(callback, thisArg, [value, key, this]);
        }
    }

    declare [Symbol.iterator]: () => IterableIterator<[string, string]>;
}

class URLSearchParamsIterator {
    #state: State | undefined;
    #index = 0;
    #kind: string;

    constructor(state: State, kind: string) {
        this.#state = state;
        this.#kind = kind;
    }

    next(): IteratorResult<any> {
        if (!isObject(this) || !(#state in this)) {
            throw nodeCompatibility
                ? urlTypeError(
                      'Value of \"this\" must be of type URLSearchParamsIterator',
                      'ERR_INVALID_THIS',
                  )
                : illegalInvocation('URLSearchParams Iterator');
        }

        if (this.#state === undefined) {
            return { value: undefined, done: true };
        }

        const list = entries(this.#state);

        if (this.#index >= list.length) {
            this.#state = undefined;
            return { value: undefined, done: true };
        }

        const key = list[this.#index++];
        const value = list[this.#index++];

        if (this.#kind === 'keys') {
            return { value: key, done: false };
        }

        if (this.#kind === 'values') {
            return { value, done: false };
        }

        return { value: [key, value], done: false };
    }

    declare [Symbol.iterator]: () => IterableIterator<any>;
}

ObjectSetPrototypeOf(
    URLSearchParamsIterator.prototype,
    ObjectGetPrototypeOf(ObjectGetPrototypeOf([][SymbolIterator]())),
);
ObjectDefineProperty(URLSearchParamsIterator.prototype, SymbolToStringTag, {
    __proto__: null,
    value: 'URLSearchParams Iterator',
    configurable: true,
} as PropertyDescriptor);
ObjectDefineProperty(URLSearchParams.prototype, SymbolIterator, {
    __proto__: null,
    value: URLSearchParams.prototype.entries,
    writable: true,
    enumerable: true,
    configurable: true,
} as PropertyDescriptor);

defineInterface(URL.prototype, 'URL', [
    'href',
    'origin',
    'protocol',
    'username',
    'password',
    'host',
    'hostname',
    'port',
    'pathname',
    'search',
    'searchParams',
    'hash',
    'toString',
    'toJSON',
]);
defineInterface(URLSearchParams.prototype, 'URLSearchParams', [
    'size',
    'append',
    'delete',
    'get',
    'getAll',
    'has',
    'set',
    'sort',
    'toString',
    'entries',
    'keys',
    'values',
    'forEach',
]);

for (const name of ['canParse', 'parse']) {
    ObjectDefineProperty(URL, name, {
        __proto__: null,
        enumerable: true,
    } as PropertyDescriptor);
}

ReflectDeleteProperty(URLSearchParamsIterator.prototype, 'constructor');
ObjectDefineProperty(URLSearchParamsIterator.prototype, 'next', {
    __proto__: null,
    enumerable: true,
} as PropertyDescriptor);
