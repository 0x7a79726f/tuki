// Port of Node's lib/internal/test_runner/mock/mock.js. Module mocking is not included
// because Node only exposes it behind --experimental-test-module-mocks.

import { primordials } from 'tuki:core/primordials';
import {
    invalidArgType,
    invalidArgValue,
    validateBoolean,
    validateFunction,
    validateInteger,
    validateObject,
} from 'tuki:node/errors';
import { MockTimers } from 'tuki:node-test/mock-timers';

const {
    Error,
    Map,
    Proxy,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    FunctionPrototypeCall,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectGetOwnPropertyDescriptor,
    ObjectGetPrototypeOf,
    ReflectApply,
    ReflectConstruct,
    ReflectGet,
    MapPrototypeSet,
    MapPrototypeGet,
    MapPrototypeHas,
    MapPrototypeDelete,
} = primordials;

const kEmptyObject = ObjectFreeze({ __proto__: null }) as Record<string, unknown>;

function kDefaultFunction() {}

type Restore =
    | { original: Function }
    | {
          descriptor: PropertyDescriptor;
          object: object;
          methodName: PropertyKey;
      };

interface MockCall {
    arguments: unknown[];
    error: unknown;
    result: unknown;
    stack: Error;
    target: unknown;
    this: unknown;
}

let trackCall: (context: MockFunctionContext, call: MockCall) => void;
let nextImpl: (context: MockFunctionContext) => Function;

export class MockFunctionContext {
    #calls: MockCall[] = [];
    #mocks = new Map<number, Function>();
    #implementation: Function;
    #restore: Restore;
    #times: number;

    constructor(implementation: Function, restore: Restore, times: number) {
        this.#implementation = implementation;
        this.#restore = restore;
        this.#times = times;
    }

    get calls() {
        return ArrayPrototypeSlice(this.#calls, 0);
    }

    callCount() {
        return this.#calls.length;
    }

    mockImplementation(implementation: Function) {
        validateFunction(implementation, 'implementation');

        this.#implementation = implementation;
    }

    mockImplementationOnce(implementation: Function, onCall?: number) {
        validateFunction(implementation, 'implementation');

        const nextCall = this.#calls.length;
        const call = onCall ?? nextCall;

        validateInteger(call, 'onCall', nextCall);
        MapPrototypeSet(this.#mocks, call, implementation);
    }

    restore() {
        const restore = this.#restore;

        if ('methodName' in restore) {
            ObjectDefineProperty(restore.object, restore.methodName, {
                __proto__: null,
                ...restore.descriptor,
            } as PropertyDescriptor);
        } else {
            this.#implementation = restore.original;
        }
    }

    resetCalls() {
        this.#calls = [];
    }

    static {
        trackCall = (context, call) => {
            ArrayPrototypePush(context.#calls, call);
        };

        nextImpl = (context) => {
            const nextCall = context.#calls.length;
            const mock = MapPrototypeGet(context.#mocks, nextCall);
            const implementation = mock ?? context.#implementation;

            if (nextCall + 1 === context.#times) {
                context.restore();
            }

            MapPrototypeDelete(context.#mocks, nextCall);

            return implementation;
        };
    }
}

interface PropertyAccess {
    type: 'get' | 'set';
    value: unknown;
    stack: Error;
}

export class MockPropertyContext {
    #object: Record<PropertyKey, unknown>;
    #propertyName: PropertyKey;
    #value: unknown;
    #originalValue: unknown;
    #descriptor: PropertyDescriptor;
    #accesses: PropertyAccess[] = [];
    #onceValues = new Map<number, unknown>();

    constructor(object: object, propertyName: PropertyKey, ...value: unknown[]) {
        const target = object as Record<PropertyKey, unknown>;

        this.#object = target;
        this.#propertyName = propertyName;
        this.#originalValue = target[propertyName];
        this.#value = value.length > 0 ? value[0] : this.#originalValue;

        const descriptor = ObjectGetOwnPropertyDescriptor(object, propertyName);

        if (!descriptor) {
            throw invalidArgValue(
                'propertyName',
                propertyName as never,
                'is not a property of the object',
            );
        }

        this.#descriptor = descriptor;

        ObjectDefineProperty(object, propertyName, {
            __proto__: null,
            configurable: descriptor.configurable,
            enumerable: descriptor.enumerable,
            get: () => {
                const nextValue = this.#getAccessValue(this.#value);

                ArrayPrototypePush(this.#accesses, {
                    __proto__: null,
                    type: 'get',
                    value: nextValue,
                    stack: new Error(),
                } as PropertyAccess);

                return nextValue;
            },
            set: (nextValue: unknown) => this.mockImplementation(nextValue),
        } as PropertyDescriptor);
    }

    get accesses() {
        return ArrayPrototypeSlice(this.#accesses, 0);
    }

    accessCount() {
        return this.#accesses.length;
    }

    mockImplementation(value: unknown) {
        if (!this.#descriptor.writable) {
            throw invalidArgValue('propertyName', this.#propertyName as never, 'cannot be set');
        }

        const nextValue = this.#getAccessValue(value);

        ArrayPrototypePush(this.#accesses, {
            __proto__: null,
            type: 'set',
            value: nextValue,
            stack: new Error(),
        } as PropertyAccess);

        this.#value = nextValue;
    }

    #getAccessValue(value: unknown) {
        const accessIndex = this.#accesses.length;

        if (MapPrototypeHas(this.#onceValues, accessIndex)) {
            const onceValue = MapPrototypeGet(this.#onceValues, accessIndex);

            MapPrototypeDelete(this.#onceValues, accessIndex);

            return onceValue;
        }

        return value;
    }

    mockImplementationOnce(value: unknown, onAccess?: number) {
        const nextAccess = this.#accesses.length;
        const accessIndex = onAccess ?? nextAccess;

        validateInteger(accessIndex, 'onAccess', nextAccess);
        MapPrototypeSet(this.#onceValues, accessIndex, value);
    }

    resetAccesses() {
        this.#accesses = [];
    }

    restore() {
        ObjectDefineProperty(this.#object, this.#propertyName, {
            __proto__: null,
            ...this.#descriptor,
            value: this.#originalValue,
        } as PropertyDescriptor);
    }
}

interface TrackedMock {
    context: object;
    restore: Function;
}

function validateTimes(value: unknown, name: string) {
    if (value === Infinity) {
        return;
    }

    validateInteger(value, name, 1);
}

function validateStringOrSymbol(value: unknown, name: string) {
    if (typeof value !== 'string' && typeof value !== 'symbol') {
        throw invalidArgType(name, 'one of type string or symbol', value);
    }
}

function findMethodOnPrototypeChain(instance: object, methodName: PropertyKey) {
    let host: object | null = instance;

    while (host !== null) {
        const descriptor = ObjectGetOwnPropertyDescriptor(host, methodName);

        if (descriptor) {
            return descriptor;
        }

        host = ObjectGetPrototypeOf(host);
    }

    return undefined;
}

interface MethodOptions {
    getter?: boolean;
    setter?: boolean;
    times?: number;
}

export class MockTracker {
    #mocks: TrackedMock[] = [];
    #timers: MockTimers | undefined;

    get timers() {
        this.#timers ??= new MockTimers();

        return this.#timers;
    }

    fn(
        original: unknown = function () {},
        implementation: unknown = original,
        options: unknown = kEmptyObject,
    ) {
        if (original !== null && typeof original === 'object') {
            options = original;
            original = function () {};
            implementation = original;
        } else if (implementation !== null && typeof implementation === 'object') {
            options = implementation;
            implementation = original;
        }

        validateFunction(original, 'original');
        validateFunction(implementation, 'implementation');
        validateObject(options, 'options');

        const { times = Infinity } = options as { times?: number };

        validateTimes(times, 'options.times');

        const context = new MockFunctionContext(
            implementation,
            { __proto__: null, original } as Restore,
            times,
        );

        return this.#setupMock(context, original);
    }

    method(
        objectOrFunction: object,
        methodName: PropertyKey,
        implementation: unknown = kDefaultFunction,
        options: unknown = kEmptyObject,
    ) {
        validateStringOrSymbol(methodName, 'methodName');

        if (typeof objectOrFunction !== 'function') {
            validateObject(objectOrFunction, 'object');
        }

        if (implementation !== null && typeof implementation === 'object') {
            options = implementation;
            implementation = kDefaultFunction;
        }

        validateFunction(implementation, 'implementation');
        validateObject(options, 'options');

        const { getter = false, setter = false, times = Infinity } = options as MethodOptions;

        validateBoolean(getter, 'options.getter');
        validateBoolean(setter, 'options.setter');
        validateTimes(times, 'options.times');

        if (setter && getter) {
            throw invalidArgValue('options.setter', setter, "cannot be used with 'options.getter'");
        }

        const descriptor = findMethodOnPrototypeChain(objectOrFunction, methodName);
        let original: unknown;

        if (getter) {
            original = descriptor?.get;
        } else if (setter) {
            original = descriptor?.set;
        } else {
            original = descriptor?.value;
        }

        if (typeof original !== 'function') {
            throw invalidArgValue('methodName', original as never, 'must be a method');
        }

        const restore = {
            __proto__: null,
            descriptor,
            object: objectOrFunction,
            methodName,
        } as Restore;
        const resolvedImplementation =
            implementation === kDefaultFunction ? original : implementation;
        const context = new MockFunctionContext(resolvedImplementation, restore, times);
        const mock = this.#setupMock(context, original);
        const mockDescriptor: PropertyDescriptor = {
            __proto__: null,
            configurable: descriptor!.configurable,
            enumerable: descriptor!.enumerable,
        } as PropertyDescriptor;

        if (getter) {
            mockDescriptor.get = mock as () => unknown;
            mockDescriptor.set = descriptor!.set;
        } else if (setter) {
            mockDescriptor.get = descriptor!.get;
            mockDescriptor.set = mock as (value: unknown) => void;
        } else {
            mockDescriptor.writable = descriptor!.writable;
            mockDescriptor.value = mock;
        }

        ObjectDefineProperty(objectOrFunction, methodName, mockDescriptor);

        return mock;
    }

    getter(
        object: object,
        methodName: PropertyKey,
        implementation: unknown = kDefaultFunction,
        options: unknown = kEmptyObject,
    ) {
        if (implementation !== null && typeof implementation === 'object') {
            options = implementation;
            implementation = kDefaultFunction;
        } else {
            validateObject(options, 'options');
        }

        const { getter = true } = options as MethodOptions;

        if (getter === false) {
            throw invalidArgValue('options.getter', getter, 'cannot be false');
        }

        return this.method(object, methodName, implementation, {
            __proto__: null,
            ...(options as object),
            getter,
        });
    }

    setter(
        object: object,
        methodName: PropertyKey,
        implementation: unknown = kDefaultFunction,
        options: unknown = kEmptyObject,
    ) {
        if (implementation !== null && typeof implementation === 'object') {
            options = implementation;
            implementation = kDefaultFunction;
        } else {
            validateObject(options, 'options');
        }

        const { setter = true } = options as MethodOptions;

        if (setter === false) {
            throw invalidArgValue('options.setter', setter, 'cannot be false');
        }

        return this.method(object, methodName, implementation, {
            __proto__: null,
            ...(options as object),
            setter,
        });
    }

    property(object: object, propertyName: PropertyKey, ...value: unknown[]) {
        validateObject(object, 'object');
        validateStringOrSymbol(propertyName, 'propertyName');

        const context =
            value.length > 0
                ? new MockPropertyContext(object, propertyName, value[0])
                : new MockPropertyContext(object, propertyName);

        ArrayPrototypePush(this.#mocks, { context, restore: restoreProperty });

        return new Proxy(object, {
            __proto__: null,
            get(target, property, receiver) {
                if (property === 'mock') {
                    return context;
                }

                return ReflectGet(target, property, receiver);
            },
        } as ProxyHandler<object>);
    }

    reset() {
        this.restoreAll();
        this.#timers?.reset();
        this.#mocks = [];
    }

    restoreAll() {
        for (let index = 0; index < this.#mocks.length; index++) {
            const { context, restore } = this.#mocks[index];

            FunctionPrototypeCall(restore, context);
        }
    }

    #setupMock(context: MockFunctionContext, fnToMatch: Function) {
        const mock = new Proxy(fnToMatch, {
            __proto__: null,
            apply(_fn, thisArg, argList) {
                const fn = nextImpl(context);
                let result: unknown;
                let error: unknown;

                try {
                    result = ReflectApply(fn, thisArg, argList);
                } catch (caught) {
                    error = caught;
                    throw caught;
                } finally {
                    trackCall(context, {
                        __proto__: null,
                        arguments: argList,
                        error,
                        result,
                        stack: new Error(),
                        target: undefined,
                        this: thisArg,
                    } as MockCall);
                }

                return result;
            },
            construct(target, argList, newTarget) {
                const realTarget = nextImpl(context);
                let result: unknown;
                let error: unknown;

                try {
                    result = ReflectConstruct(realTarget, argList, newTarget);
                } catch (caught) {
                    error = caught;
                    throw caught;
                } finally {
                    trackCall(context, {
                        __proto__: null,
                        arguments: argList,
                        error,
                        result,
                        stack: new Error(),
                        target,
                        this: result,
                    } as MockCall);
                }

                return result as object;
            },
            get(target, property, receiver) {
                if (property === 'mock') {
                    return context;
                }

                return ReflectGet(target, property, receiver);
            },
        } as ProxyHandler<Function>);

        ArrayPrototypePush(this.#mocks, { context, restore: restoreFunction });

        return mock;
    }
}

// Captured so that user code replacing a context's restore() does not change what
// restoreAll() does, as in Node.
const restoreFunction = MockFunctionContext.prototype.restore;
const restoreProperty = MockPropertyContext.prototype.restore;
