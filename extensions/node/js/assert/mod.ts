import { primordials } from 'tuki:core/primordials';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateObject,
    validateOneOf,
    validateUint32,
} from 'tuki:node/errors';
import process from 'node:process';
import { deepEqual as compare, partialDeepEqual } from 'tuki:node/comparisons';
import { inspect } from 'node:util';

const {
    Error,
    TypeError,
    ObjectIs,
    ObjectAssign,
    ObjectKeys,
    FunctionPrototypeSymbolHasInstance,
    ReflectApply,
    RegExpSource,
    RegExpPrototypeExec,
    String: StringCtor,
    PromiseResolve,
    ErrorIsError,
    ObjectDefineProperty,
    ObjectFreeze,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeJoin,
    StringPrototypeSplit,
    StringPrototypeSlice,
    StringPrototypeRepeat,
    ObjectGetPrototypeOf,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    Proxy,
} = primordials;

const optionsByInstance = new WeakMap();
const getOptions = (receiver) => WeakMapPrototypeGet(optionsByInstance, receiver);
const readable = {
    strictEqual: 'Expected values to be strictly equal:',
    deepStrictEqual: 'Expected values to be strictly deep-equal:',
    partialDeepStrictEqual: 'Expected values to be partially and strictly deep-equal:',
    notStrictEqual: 'Expected "actual" to be strictly unequal to:',
    notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
    deepEqual: 'Expected values to be loosely deep-equal:',
    notDeepEqual: 'Expected "actual" not to be loosely deep-equal to:',
};

function inspectValue(value) {
    return inspect(value, {
        colors: false,
        compact: false,
        customInspect: false,
        depth: 1000,
        maxArrayLength: Infinity,
        sorted: true,
        getters: true,
    });
}

// A bounded line diff keeps assertion failures useful without quadratic memory
// consumption on large objects. Show full changed blocks when the bound is exceeded.
function lineDiff(actual, expected) {
    const a = StringPrototypeSplit(actual, '\n');
    const b = StringPrototypeSplit(expected, '\n');
    const lines = [];
    if (a.length * b.length > 1000000) {
        for (let i = 0; i < a.length; i++) ArrayPrototypePush(lines, '+ ' + a[i]);
        for (let i = 0; i < b.length; i++) ArrayPrototypePush(lines, '- ' + b[i]);
        return ArrayPrototypeJoin(lines, '\n');
    }
    const rows = [];
    for (let i = 0; i <= a.length; i++) rows[i] = new Uint32Array(b.length + 1);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            rows[i][j] =
                a[i] === b[j]
                    ? rows[i + 1][j + 1] + 1
                    : rows[i + 1][j] >= rows[i][j + 1]
                      ? rows[i + 1][j]
                      : rows[i][j + 1];
        }
    }
    let i = 0;
    let j = 0;
    const removed = [];
    const added = [];
    function flush() {
        for (let k = 0; k < added.length; k++) ArrayPrototypePush(lines, '+ ' + added[k]);
        for (let k = 0; k < removed.length; k++) ArrayPrototypePush(lines, '- ' + removed[k]);
        added.length = removed.length = 0;
    }
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            flush();
            ArrayPrototypePush(lines, '  ' + a[i]);
            i++;
            j++;
        } else if (i < a.length && (j === b.length || rows[i + 1][j] >= rows[i][j + 1])) {
            ArrayPrototypePush(added, a[i++]);
        } else {
            ArrayPrototypePush(removed, b[j++]);
        }
    }
    flush();
    return ArrayPrototypeJoin(lines, '\n');
}

function assertionMessage(actual, expected, operator, message, diff) {
    const custom = message != null ? StringCtor(message) : undefined;
    const strictDiff =
        operator === 'strictEqual' ||
        operator === 'deepStrictEqual' ||
        operator === 'partialDeepStrictEqual';
    if (custom !== undefined && !strictDiff) return custom;
    let a = inspectValue(actual);
    let b = inspectValue(expected);
    const objects =
        actual !== null &&
        expected !== null &&
        (typeof actual === 'object' || typeof actual === 'function') &&
        (typeof expected === 'object' || typeof expected === 'function');
    let title = readable[operator];
    if (strictDiff) {
        if (operator === 'strictEqual' && objects) {
            title = 'Expected "actual" to be reference-equal to "expected":';
        }
        if (a === b) {
            return (
                (custom ??
                    (operator === 'strictEqual' && objects
                        ? 'Values have same structure but are not reference-equal:'
                        : title)) +
                '\n\n' +
                a +
                '\n'
            );
        }
        const length =
            a.length +
            b.length -
            (typeof actual === 'string' ? 2 : 0) -
            (typeof expected === 'string' ? 2 : 0);
        if (
            !objects &&
            length <= 12 &&
            !(actual === 0 && expected === 0) &&
            StringPrototypeSplit(a, '\n').length === 1 &&
            StringPrototypeSplit(b, '\n').length === 1
        ) {
            return (custom ?? title) + '\n\n' + a + ' !== ' + b + '\n';
        }
        if (diff !== 'full') {
            if (a.length > 10000) a = StringPrototypeSlice(a, 0, 9997) + '...';
            if (b.length > 10000) b = StringPrototypeSlice(b, 0, 9997) + '...';
        }
        let result = (custom ?? title) + '\n+ actual - expected\n\n' + lineDiff(a, b);
        if (
            typeof actual === 'string' &&
            typeof expected === 'string' &&
            a.length + b.length <= (process.stderr.isTTY ? process.stderr.columns : 80)
        ) {
            let index = 0;
            while (index < a.length && a[index] === b[index]) index++;
            if (index >= 3 && index < a.length)
                result += '\n' + StringPrototypeRepeat(' ', index + 2) + '^';
        }
        return result + '\n';
    }
    if (operator === 'notStrictEqual' || operator === 'notDeepStrictEqual') {
        if (operator === 'notStrictEqual' && objects)
            title = 'Expected "actual" not to be reference-equal to "expected":';
        return (
            title +
            (a.length > 5 ? '\n\n' : ' ') +
            a +
            (StringPrototypeSplit(a, '\n').length > 1 ? '\n' : '')
        );
    }
    if (operator === 'deepEqual')
        return title + '\n\n' + a + '\n\nshould loosely deep-equal\n\n' + b;
    if (operator === 'notDeepEqual') {
        return a === b
            ? title + '\n\n' + a
            : 'Expected values not to be loosely deep-equal:\n\n' +
                  a +
                  '\n\nshould not loosely deep-equal\n\n' +
                  b;
    }
    return a + ' ' + operator + ' ' + b;
}

interface AssertionErrorOptions {
    actual?: unknown;
    expected?: unknown;
    operator?: string;
    message?: string | Error;
    details?: {
        message?: unknown;
        actual?: unknown;
        expected?: unknown;
        operator?: string;
        stack?: unknown;
    }[];
    diff?: string;
    stackStartFn?: Function;
    stackStartFunction?: Function;
}

export class AssertionError extends Error {
    actual: unknown;
    expected: unknown;
    operator: string | undefined;
    generatedMessage: boolean;
    code = 'ERR_ASSERTION';
    diff: string;

    constructor(options: AssertionErrorOptions) {
        validateObject(options, 'options');
        const {
            actual,
            expected,
            operator,
            message,
            details,
            diff = 'simple',
            stackStartFn,
            stackStartFunction,
        } = options;
        super(assertionMessage(actual, expected, operator, message, diff));
        ObjectDefineProperty(this, 'name', {
            value: 'AssertionError',
            writable: true,
            configurable: true,
        });
        this.generatedMessage = !message;
        this.actual = details ? undefined : actual;
        this.expected = details ? undefined : expected;
        this.operator = details ? undefined : operator;
        this.diff = diff;
        if (details) {
            for (let i = 0; i < details.length; i++) {
                const item = details[i];
                this['message ' + i] = item.message;
                this['actual ' + i] = item.actual;
                this['expected ' + i] = item.expected;
                this['operator ' + i] = item.operator;
                this['stack trace ' + i] = item.stack;
            }
        }
        const capture = Error.captureStackTrace;
        if (typeof capture === 'function')
            capture(this, stackStartFn ?? stackStartFunction ?? AssertionError);
    }

    toString() {
        return this.name + ' [' + this.code + ']: ' + this.message;
    }
}

function failure(actual, expected, operator, message?, receiver?, stackStartFn?): never {
    if (ErrorIsError?.(message)) throw message;
    throw new AssertionError({
        actual,
        expected,
        operator,
        message,
        diff: getOptions(receiver)?.diff,
        stackStartFn: stackStartFn ?? failure,
    });
}

function requirePair(count) {
    if (count < 2)
        throw codedError(
            TypeError,
            'ERR_MISSING_ARGS',
            'The "actual" and "expected" arguments must be specified',
        );
}

function innerOk(value, message, count, receiver, start) {
    if (!value) {
        if (count === 0) {
            const error = new AssertionError({
                actual: undefined,
                expected: true,
                operator: '==',
                message: 'No value argument passed to `assert.ok()`',
                stackStartFn: start,
            });
            error.generatedMessage = true;
            throw error;
        }
        failure(value, true, '==', message, receiver, start);
    }
}

export function ok(value?: unknown, message?: string | Error): asserts value {
    innerOk(value, message, arguments.length, this, ok);
}

let warned = false;
export function fail(actual?, expected?, message?, operator?, stackStartFn?): never {
    let generated = false;
    if (arguments.length <= 1) {
        if (actual == null) {
            message = 'Failed';
            generated = true;
        } else {
            message = actual;
            actual = undefined;
        }
    } else {
        if (!warned) {
            warned = true;
            process.emitWarning(
                'assert.fail() with more than one argument is deprecated. ' +
                    'Please use assert.strictEqual() instead or only pass a message.',
                'DeprecationWarning',
                'DEP0094',
            );
        }
        if (arguments.length === 2) operator = '!=';
    }
    if (ErrorIsError?.(message)) throw message;
    const error = new AssertionError({
        actual,
        expected,
        operator: operator ?? 'fail',
        message,
        stackStartFn: stackStartFn ?? fail,
        diff: getOptions(this)?.diff,
    });
    if (generated) error.generatedMessage = true;
    throw error;
}
export function equal(actual, expected, message?) {
    requirePair(arguments.length);
    if (actual != expected && !(actual !== actual && expected !== expected))
        failure(actual, expected, '==', message, this, equal);
}
export function notEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (actual == expected || (actual !== actual && expected !== expected))
        failure(actual, expected, '!=', message, this, notEqual);
}
export function strictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (!ObjectIs(actual, expected))
        failure(actual, expected, 'strictEqual', message, this, strictEqual);
}
export function notStrictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (ObjectIs(actual, expected))
        failure(actual, expected, 'notStrictEqual', message, this, notStrictEqual);
}
export function deepEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (!compare(actual, expected, false))
        failure(actual, expected, 'deepEqual', message, this, deepEqual);
}
export function notDeepEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (compare(actual, expected, false))
        failure(actual, expected, 'notDeepEqual', message, this, notDeepEqual);
}
export function deepStrictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (!compare(actual, expected, true, getOptions(this)?.skipPrototype))
        failure(actual, expected, 'deepStrictEqual', message, this, deepStrictEqual);
}
export function notDeepStrictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (compare(actual, expected, true, getOptions(this)?.skipPrototype))
        failure(actual, expected, 'notDeepStrictEqual', message, this, notDeepStrictEqual);
}
export function partialDeepStrictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (!partialDeepEqual(actual, expected))
        failure(actual, expected, 'partialDeepStrictEqual', message, this, partialDeepStrictEqual);
}

function isRegExp(value) {
    try {
        RegExpSource(value);
        return true;
    } catch {
        return false;
    }
}
function matchesRegex(regex, value) {
    return RegExpPrototypeExec(regex, value) !== null;
}
function internalMatch(value, regexp, message, matching, receiver, fn) {
    if (!isRegExp(regexp)) throw invalidArgType('regexp', 'an instance of RegExp', regexp);
    if (typeof value === 'string' && matchesRegex(regexp, value) === matching) return;
    if (ErrorIsError?.(message)) throw message;
    const generated = !message;
    const description =
        typeof value !== 'string'
            ? 'The "string" argument must be of type string. Received type ' +
              typeof value +
              ' (' +
              inspect(value) +
              ')'
            : (matching
                  ? 'The input did not match the regular expression '
                  : 'The input was expected to not match the regular expression ') +
              inspect(regexp) +
              '. Input:\n\n' +
              inspect(value) +
              '\n';
    const error = new AssertionError({
        actual: value,
        expected: regexp,
        operator: fn.name,
        message: message || description,
        diff: getOptions(receiver)?.diff,
        stackStartFn: fn,
    });
    error.generatedMessage = generated;
    throw error;
}

export function match(value, regexp, message?) {
    internalMatch(value, regexp, message, true, this, match);
}
export function doesNotMatch(value, regexp, message?) {
    internalMatch(value, regexp, message, false, this, doesNotMatch);
}
export function ifError(error) {
    if (error !== null && error !== undefined)
        failure(
            error,
            null,
            'ifError',
            'ifError got unwanted exception: ' +
                (ErrorIsError?.(error) ? error.message || error.name : inspectValue(error)),
            this,
            ifError,
        );
}

function checkFunction(fn) {
    if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn);
}
function errorClass(expected) {
    let prototype = expected;
    while (prototype !== null) {
        if (prototype === Error) return true;
        prototype = ObjectGetPrototypeOf(prototype);
    }
    return false;
}

function checkThrown(thrown, error, expected, message, fn, negative, receiver, argumentCount) {
    const operator = fn.name;
    const exception =
        operator === 'rejects' || operator === 'doesNotReject' ? 'rejection' : 'exception';
    const diff = getOptions(receiver)?.diff;
    function assertion(
        text,
        generated = false,
        actual = error,
        expectation = expected,
        op = operator,
    ): never {
        const failure = new AssertionError({
            actual,
            expected: expectation,
            message: text,
            operator: op,
            stackStartFn: fn,
            diff,
        });
        failure.operator = operator;
        if (generated) failure.generatedMessage = true;
        throw failure;
    }

    if (negative && !thrown) return;
    if (typeof expected === 'string') {
        if (!negative && argumentCount >= 3)
            throw invalidArgType('error', ['Object', 'Error', 'Function', 'RegExp'], expected);
        if (!negative && thrown && (error === expected || error?.message === expected)) {
            const reason =
                error === expected
                    ? 'The error "' + expected + '"'
                    : 'The error message "' + expected + '"';
            throw codedError(
                TypeError,
                'ERR_AMBIGUOUS_ARGUMENT',
                'The "error/message" argument is ambiguous. ' +
                    reason +
                    ' is identical to the message.',
            );
        }
        message = expected;
        expected = undefined;
    }
    if (
        !negative &&
        expected != null &&
        typeof expected !== 'object' &&
        typeof expected !== 'function'
    )
        throw invalidArgType('error', ['Object', 'Error', 'Function', 'RegExp'], expected);

    if (!thrown) {
        assertion(
            'Missing expected ' +
                exception +
                (expected?.name ? ' (' + expected.name + ')' : '') +
                (message ? ': ' + message : '.'),
        );
    }
    if (negative) {
        let matches = !expected;
        if (isRegExp(expected)) matches = matchesRegex(expected, StringCtor(error));
        else if (typeof expected === 'function') {
            matches =
                (expected.prototype !== undefined &&
                    FunctionPrototypeSymbolHasInstance(expected, error)) ||
                (!errorClass(expected) && ReflectApply(expected, {}, [error]) === true);
        } else if (expected) throw invalidArgType('expected', ['Function', 'RegExp'], expected);
        if (matches)
            assertion(
                'Got unwanted ' +
                    exception +
                    (message ? ': ' + message : '.') +
                    '\nActual message: "' +
                    error?.message +
                    '"',
            );
        throw error;
    }
    if (!expected) return;
    if (isRegExp(expected)) {
        const value = StringCtor(error);
        if (!matchesRegex(expected, value))
            assertion(
                message ||
                    'The input did not match the regular expression ' +
                        inspect(expected) +
                        '. Input:\n\n' +
                        inspect(value) +
                        '\n',
                !message,
            );
        return;
    }
    if (typeof expected === 'function') {
        if (expected.prototype !== undefined && FunctionPrototypeSymbolHasInstance(expected, error))
            return;
        if (errorClass(expected)) {
            const name = ErrorIsError?.(error)
                ? error.constructor?.name || error.name
                : inspect(error, { depth: -1 });
            assertion(
                message ||
                    'The error is expected to be an instance of "' +
                        expected.name +
                        '". Received "' +
                        name +
                        '"' +
                        (ErrorIsError?.(error) && error.message
                            ? '\n\nError message:\n\n' + error.message
                            : ''),
                !message,
            );
        }
        const result = ReflectApply(expected, {}, [error]);
        if (result !== true)
            assertion(
                message ||
                    'The ' +
                        (expected.name ? '"' + expected.name + '" ' : '') +
                        'validation function is expected to return "true". Received ' +
                        inspect(result) +
                        (ErrorIsError?.(error) ? '\n\nCaught error:\n\n' + error : ''),
                !message,
            );
        return;
    }
    const keys = ObjectKeys(expected);
    if (ErrorIsError?.(expected)) ArrayPrototypePush(keys, 'name', 'message');
    else if (keys.length === 0)
        throw invalidArgValue('error', expected, 'may not be an empty object');
    if (error === null || typeof error !== 'object')
        assertion(message, !message, error, expected, 'deepStrictEqual');
    const actualValues = {};
    const expectedValues = {};
    let matches = true;
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const actual = error[key];
        const wanted = expected[key];
        const regexMatch =
            typeof actual === 'string' && isRegExp(wanted) && matchesRegex(wanted, actual);
        if (!regexMatch && (!(key in error) || !compare(actual, wanted))) matches = false;
        if (key in error)
            ObjectDefineProperty(actualValues, key, {
                value: actual,
                enumerable: true,
                configurable: true,
            });
        ObjectDefineProperty(expectedValues, key, {
            value: regexMatch ? actual : wanted,
            enumerable: true,
            configurable: true,
        });
    }
    if (!matches) {
        const mismatch = new AssertionError({
            actual: actualValues,
            expected: expectedValues,
            operator: 'deepStrictEqual',
            message,
            diff,
            stackStartFn: fn,
        });
        mismatch.actual = error;
        mismatch.expected = expected;
        mismatch.operator = operator;
        throw mismatch;
    }
}
export function throws(fn, expected?, message?) {
    checkFunction(fn);
    let thrown = false,
        error;
    try {
        fn();
    } catch (caught) {
        thrown = true;
        error = caught;
    }
    checkThrown(thrown, error, expected, message, throws, false, this, arguments.length);
}
export function doesNotThrow(fn, expected?, message?) {
    checkFunction(fn);
    let thrown = false,
        error;
    try {
        fn();
    } catch (caught) {
        thrown = true;
        error = caught;
    }
    checkThrown(thrown, error, expected, message, doesNotThrow, true, this, arguments.length);
}
async function checkRejected(operation, expected, message, fn, negative, receiver, argumentCount) {
    const callable = typeof operation === 'function';
    const promise = callable ? operation() : operation;
    if (
        promise === null ||
        typeof promise !== 'object' ||
        typeof promise.then !== 'function' ||
        typeof promise.catch !== 'function'
    ) {
        if (!callable) throw invalidArgType('promiseFn', ['Function', 'Promise'], operation);
        throw codedError(
            TypeError,
            'ERR_INVALID_RETURN_VALUE',
            'Expected instance of Promise to be returned from the "promiseFn" function but got ' +
                (promise == null ? StringCtor(promise) : 'type ' + typeof promise) +
                '.',
        );
    }
    let thrown = false,
        error;
    try {
        await PromiseResolve(promise);
    } catch (caught) {
        thrown = true;
        error = caught;
    }
    checkThrown(thrown, error, expected, message, fn, negative, receiver, argumentCount);
}
export async function rejects(operation, expected?, message?) {
    await checkRejected(operation, expected, message, rejects, false, this, arguments.length);
}
export async function doesNotReject(operation, expected?, message?) {
    await checkRejected(operation, expected, message, doesNotReject, true, this, arguments.length);
}

// The tracker records calls without changing the wrapped function's receiver or return value.
const noop = function () {};
ObjectDefineProperty(noop, 'name', { value: '' });

export class CallTracker {
    #checks = [];
    #tracked = new WeakMap();

    #get(tracked) {
        const check = WeakMapPrototypeGet(this.#tracked, tracked);
        if (!check) throw invalidArgValue('tracked', tracked, 'is not a tracked function');
        return check;
    }

    calls(fn?, expected = 1) {
        // Node sets _exiting while 'exit' listeners run. Tuki's process has no such flag.
        if ((process as { _exiting?: boolean })._exiting)
            throw codedError(
                Error,
                'ERR_UNAVAILABLE_DURING_EXIT',
                'Cannot call function during process exit',
            );
        if (typeof fn === 'number') {
            expected = fn;
            fn = undefined;
        }
        if (fn === undefined) fn = noop;
        validateUint32(expected, 'expected', true);
        if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn);
        const check = { expected, name: fn.name || 'calls', stack: new Error(), calls: [] };
        // A null prototype keeps traps from being inherited from Object.prototype.
        const tracked = new Proxy(fn, <ProxyHandler<any>>{
            __proto__: null,
            apply(target, thisArg, args) {
                ArrayPrototypePush(
                    check.calls,
                    ObjectFreeze({
                        thisArg,
                        arguments: ObjectFreeze(ArrayPrototypeSlice(args)),
                    }),
                );
                return ReflectApply(target, thisArg, args);
            },
        });
        ArrayPrototypePush(this.#checks, check);
        WeakMapPrototypeSet(this.#tracked, tracked, check);
        return tracked;
    }

    getCalls(tracked) {
        return ObjectFreeze(ArrayPrototypeSlice(this.#get(tracked).calls));
    }

    reset(tracked?) {
        if (tracked !== undefined) {
            this.#get(tracked).calls = [];
            return;
        }
        for (let i = 0; i < this.#checks.length; i++) this.#checks[i].calls = [];
    }

    report() {
        const errors = [];
        for (let i = 0; i < this.#checks.length; i++) {
            const { expected, name, stack, calls } = this.#checks[i];
            if (calls.length !== expected)
                ArrayPrototypePush(errors, {
                    message:
                        'Expected the ' +
                        name +
                        ' function to be executed ' +
                        expected +
                        ' time(s) but was executed ' +
                        calls.length +
                        ' time(s).',
                    actual: calls.length,
                    expected,
                    operator: name,
                    stack,
                });
        }
        return errors;
    }

    verify() {
        const details = this.report();
        if (details.length !== 0)
            throw new AssertionError({
                message:
                    details.length === 1
                        ? details[0].message
                        : 'Functions were not called the expected number of times',
                details,
                stackStartFn: CallTracker.prototype.verify,
            });
    }
}

export function Assert(options?) {
    if (!new.target)
        throw codedError(
            TypeError,
            'ERR_CONSTRUCT_CALL_REQUIRED',
            "Cannot call 'Assert' without 'new'",
        );
    const config = ObjectAssign({ strict: true, skipPrototype: false }, options);
    if (config.diff !== undefined) validateOneOf(config.diff, 'options.diff', ['simple', 'full']);
    WeakMapPrototypeSet(optionsByInstance, this, config);
    this.AssertionError = AssertionError;
    if (config.strict) {
        this.equal = this.strictEqual;
        this.notEqual = this.notStrictEqual;
        this.deepEqual = this.deepStrictEqual;
        this.notDeepEqual = this.notDeepStrictEqual;
    }
}

const methods = {
    AssertionError,
    Assert,
    CallTracker,
    partialDeepStrictEqual,
    ok,
    fail,
    equal,
    notEqual,
    strictEqual,
    notStrictEqual,
    deepEqual,
    notDeepEqual,
    deepStrictEqual,
    notDeepStrictEqual,
    throws,
    doesNotThrow,
    rejects,
    doesNotReject,
    match,
    doesNotMatch,
    ifError,
};
ObjectAssign(Assert.prototype, {
    ...methods,
    ok(value?, message?) {
        innerOk(value, message, arguments.length, this, Assert.prototype.ok);
    },
});
delete Assert.prototype.Assert;
delete Assert.prototype.CallTracker;
delete Assert.prototype.AssertionError;

const assert = ObjectAssign(ok, methods);
export const strict = ObjectAssign(
    function strict(value?: unknown, message?: string | Error) {
        innerOk(value, message, arguments.length, this, strict);
    },
    methods,
    {
        equal: strictEqual,
        notEqual: notStrictEqual,
        deepEqual: deepStrictEqual,
        notDeepEqual: notDeepStrictEqual,
    },
);
ObjectAssign(strict, { strict });
ObjectAssign(assert, { strict });
export default assert;
