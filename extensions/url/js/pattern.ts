import { nodeCompatibility, urlTypeError } from 'tuki:url/config';
import { primordials } from 'tuki:core/primordials';
import { urlMark } from 'tuki:url/ops';
import { lazyModule } from 'tuki:core/lazy';
import { defineInterface, illegalInvocation, isObject } from 'tuki:webidl/interfaces';
import type { PatternState } from 'tuki:url/pattern-algorithms';

const load = lazyModule<typeof import('tuki:url/pattern-algorithms')>(
    'tuki:url/pattern-algorithms',
);
let algorithms: typeof import('tuki:url/pattern-algorithms');
let stateOf: (value: unknown) => PatternState;

function prepare(): void {
    algorithms ??= load();
}

class URLPatternImplementation {
    #state: PatternState;

    constructor(
        input: unknown = undefined,
        baseURL: unknown = undefined,
        options: unknown = undefined,
    ) {
        prepare();
        this.#state = algorithms.construct(arguments.length, input, baseURL, options);
        urlMark(this);
    }

    static {
        stateOf = (value) => {
            if (!isObject(value) || !(#state in value)) {
                throw nodeCompatibility
                    ? new primordials.TypeError('Illegal invocation')
                    : illegalInvocation('URLPattern');
            }

            return (value as URLPatternImplementation).#state;
        };
    }

    test(input: unknown = undefined, baseURL: unknown = undefined): boolean {
        const state = stateOf(this);

        prepare();

        return algorithms.match(state, input, baseURL, true);
    }

    exec(input: unknown = undefined, baseURL: unknown = undefined): any {
        const state = stateOf(this);

        prepare();

        return algorithms.match(state, input, baseURL, false);
    }

    get hasRegExpGroups(): boolean {
        return stateOf(this).components.hasRegExpGroups;
    }

    get protocol(): string {
        return stateOf(this).components.protocol;
    }

    get username(): string {
        return stateOf(this).components.username;
    }

    get password(): string {
        return stateOf(this).components.password;
    }

    get hostname(): string {
        return stateOf(this).components.hostname;
    }

    get port(): string {
        return stateOf(this).components.port;
    }

    get pathname(): string {
        return stateOf(this).components.pathname;
    }

    get search(): string {
        return stateOf(this).components.search;
    }

    get hash(): string {
        return stateOf(this).components.hash;
    }
}

const { ObjectDefineProperty, ReflectConstruct, TypeError } = primordials;

function createConstructor(writablePrototype: boolean) {
    function URLPattern(...args: unknown[]) {
        if (new.target === undefined) {
            throw nodeCompatibility
                ? urlTypeError(
                      'Class constructor URLPattern cannot be invoked without "new"',
                      'ERR_CONSTRUCT_CALL_REQUIRED',
                  )
                : new TypeError('URLPattern requires new');
        }

        return ReflectConstruct(URLPatternImplementation, args, new.target);
    }

    ObjectDefineProperty(URLPattern, 'prototype', {
        __proto__: null,
        value: URLPatternImplementation.prototype,
        writable: writablePrototype,
    } as PropertyDescriptor);
    ObjectDefineProperty(URLPattern.prototype, 'constructor', {
        __proto__: null,
        value: URLPattern,
        writable: true,
        configurable: true,
    } as PropertyDescriptor);

    if (writablePrototype) {
        for (const name of ['arguments', 'caller']) {
            ObjectDefineProperty(URLPattern, name, {
                __proto__: null,
                value: null,
                writable: false,
                enumerable: false,
                configurable: false,
            } as PropertyDescriptor);
        }
    }

    return URLPattern;
}

export let URLPattern = createConstructor(false);

// Node's native URLPattern constructor has a writable prototype property. Replace
// the constructor only during bootstrap, before any user code or public import.
export function enableNodeConstructor(): typeof URLPattern {
    URLPattern = createConstructor(true);

    return URLPattern;
}

defineInterface(URLPattern.prototype, 'URLPattern', [
    'protocol',
    'username',
    'password',
    'hostname',
    'port',
    'pathname',
    'search',
    'hash',
    'hasRegExpGroups',
    'test',
    'exec',
]);
