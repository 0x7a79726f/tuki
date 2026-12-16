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
            rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 :
                rows[i + 1][j] >= rows[i][j + 1] ? rows[i + 1][j] : rows[i][j + 1];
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
    const strictDiff = operator === 'strictEqual' || operator === 'deepStrictEqual' ||
        operator === 'partialDeepStrictEqual';
    if (custom !== undefined && !strictDiff) return custom;
    let a = inspectValue(actual);
    let b = inspectValue(expected);
    const objects = actual !== null && expected !== null &&
        (typeof actual === 'object' || typeof actual === 'function') &&
        (typeof expected === 'object' || typeof expected === 'function');
    let title = readable[operator];
    if (strictDiff) {
        if (operator === 'strictEqual' && objects) {
            title = 'Expected "actual" to be reference-equal to "expected":';
        }
        if (a === b) {
            return (custom ?? (operator === 'strictEqual' && objects
                ? 'Values have same structure but are not reference-equal:'
                : title)) + '\n\n' + a + '\n';
        }
        if (!objects && a.length + b.length <= 12 &&
            typeof actual !== 'string' && typeof expected !== 'string' &&
            !(actual === 0 && expected === 0)) {
            return (custom ?? title) + '\n\n' + a + ' !== ' + b + '\n';
        }
        if (diff !== 'full') {
            if (a.length > 10000) a = StringPrototypeSlice(a, 0, 9997) + '...';
            if (b.length > 10000) b = StringPrototypeSlice(b, 0, 9997) + '...';
        }
        return (custom ?? title) + '\n+ actual - expected\n\n' + lineDiff(a, b) + '\n';
    }
    if (operator === 'notStrictEqual' || operator === 'notDeepStrictEqual') {
        if (operator === 'notStrictEqual' && objects)
            title = 'Expected "actual" not to be reference-equal to "expected":';
        return title + (a.length > 5 ? '\n\n' : ' ') + a +
            (StringPrototypeSplit(a, '\n').length > 1 ? '\n' : '');
    }
    if (operator === 'deepEqual') return title + '\n\n' + a + '\n\nshould loosely deep-equal\n\n' + b;
    if (operator === 'notDeepEqual') {
        return a === b ? title + '\n\n' + a :
            'Expected values not to be loosely deep-equal:\n\n' + a +
            '\n\nshould not loosely deep-equal\n\n' + b;
    }
    return a + ' ' + operator + ' ' + b;
}

export class AssertionError extends Error {
    actual: unknown;
    expected: unknown;
    operator: string | undefined;
    generatedMessage: boolean;
    code = 'ERR_ASSERTION';
    diff: string;

    constructor(options) {
        validateObject(options, 'options');
        const { actual, expected, operator, message, details, diff = 'simple',
            stackStartFn, stackStartFunction } = options;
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
        Error.captureStackTrace?.(this, stackStartFn ?? stackStartFunction ?? AssertionError);
    }

    toString() {
        return this.name + ' [' + this.code + ']: ' + this.message;
    }
}

function failure(actual, expected, operator, message?, receiver?, stackStartFn?): never {
    if (ErrorIsError?.(message)) throw message;
    throw new AssertionError({
        actual, expected, operator, message,
        diff: getOptions(receiver)?.diff,
        stackStartFn: stackStartFn ?? failure,
    });
}

function requirePair(count) {
    if (count < 2) throw codedError(TypeError, 'ERR_MISSING_ARGS',
        'The "actual" and "expected" arguments must be specified');
}

function innerOk(value, message, count, receiver, start) {
    if (!value) {
        if (count === 0) {
            const error = new AssertionError({
                actual: undefined, expected: true, operator: '==',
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
            process.emitWarning('assert.fail() with more than one argument is deprecated. ' +
                'Please use assert.strictEqual() instead or only pass a message.',
                'DeprecationWarning', 'DEP0094');
        }
        if (arguments.length === 2) operator = '!=';
    }
    if (ErrorIsError?.(message)) throw message;
    const error = new AssertionError({
        actual, expected, operator: operator ?? 'fail', message,
        stackStartFn: stackStartFn ?? fail, diff: getOptions(this)?.diff,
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
    if (!ObjectIs(actual, expected)) failure(actual, expected, 'strictEqual', message, this, strictEqual);
}
export function notStrictEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (ObjectIs(actual, expected)) failure(actual, expected, 'notStrictEqual', message, this, notStrictEqual);
}
export function deepEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (!compare(actual, expected, false)) failure(actual, expected, 'deepEqual', message, this, deepEqual);
}
export function notDeepEqual(actual, expected, message?) {
    requirePair(arguments.length);
    if (compare(actual, expected, false)) failure(actual, expected, 'notDeepEqual', message, this, notDeepEqual);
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
export function match(value, regexp, message?) {
    if (!isRegExp(regexp)) throw invalidArgType('regexp', 'an instance of RegExp', regexp);
    if (typeof value !== 'string') throw invalidArgType('string', 'of type string', value);
    if (!matchesRegex(regexp, value))
        failure(value, regexp, 'match', message ?? 'The input did not match the regular expression ' + StringCtor(regexp) + '. Input:\n\n' + inspectValue(value) + '\n', this, match);
}
export function doesNotMatch(value, regexp, message?) {
    if (!isRegExp(regexp)) throw invalidArgType('regexp', 'an instance of RegExp', regexp);
    if (typeof value !== 'string') throw invalidArgType('string', 'of type string', value);
    if (matchesRegex(regexp, value))
        failure(value, regexp, 'doesNotMatch', message ??  'The input was expected to not match the regular expression ' + StringCtor(regexp) + '. Input:\n\n' + inspectValue(value) + '\n', this, doesNotMatch);
}
export function ifError(error) {
    if (error !== null && error !== undefined)
        failure(error, null, 'ifError', 'ifError got unwanted exception: ' +
            (ErrorIsError?.(error) ? error.message || error.name : inspectValue(error)), this, ifError);
}

function checkFunction(fn) {
    if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn);
}
function errorMatches(actual, expected): boolean {
    if (expected === undefined) return true;
    if (isRegExp(expected)) return matchesRegex(expected, StringCtor(actual));
    if (typeof expected === 'function') {
        if (expected.prototype && FunctionPrototypeSymbolHasInstance(expected, actual)) return true;
        if (
            expected === Error ||
            (expected.prototype && FunctionPrototypeSymbolHasInstance(Error, expected.prototype))
        )
            return false;
        return ReflectApply(expected, {}, [actual]) === true;
    }
    if (expected !== null && typeof expected === 'object') {
        if (actual === null || (typeof actual !== 'object' && typeof actual !== 'function'))
            return false;
        const keys = ObjectKeys(expected);
        if (ErrorIsError?.(expected)) {
            keys[keys.length] = 'name';
            keys[keys.length] = 'message';
        }
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (typeof actual[key] === 'string' && isRegExp(expected[key])) {
                if (!matchesRegex(expected[key], actual[key])) return false;
            } else if (!(key in actual) || !compare(actual[key], expected[key])) return false;
        }
        return true;
    }
    throw invalidArgType('error', 'a function, RegExp, or object', expected);
}
function checkThrown(thrown, error, expected, message, operator, negative) {
    if (typeof expected === 'string' && message === undefined) {
        message = expected;
        expected = undefined;
    }
    if (negative) {
        if (!thrown) return;
        if (errorMatches(error, expected)) failure(error, expected, operator, message);
        throw error;
    }
    if (!thrown) failure(undefined, expected, operator, message ?? 'Missing expected exception.');
    if (!errorMatches(error, expected)) {
        if (expected !== null && typeof expected === 'object' && !isRegExp(expected))
            failure(error, expected, operator, message);
        throw error;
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
    checkThrown(thrown, error, expected, message, 'throws', false);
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
    checkThrown(thrown, error, expected, message, 'doesNotThrow', true);
}
async function checkRejected(operation, expected, message, negative) {
    const promise = typeof operation === 'function' ? operation() : operation;
    if (
        promise === null ||
        (typeof promise !== 'object' && typeof promise !== 'function') ||
        typeof promise.then !== 'function'
    ) {
        throw codedError(TypeError, 'ERR_INVALID_RETURN_VALUE', 'Expected a Promise');
    }
    let thrown = false,
        error;
    try {
        await PromiseResolve(promise);
    } catch (caught) {
        thrown = true;
        error = caught;
    }
    checkThrown(thrown, error, expected, message, negative ? 'doesNotReject' : 'rejects', negative);
}
export async function rejects(operation, expected?, message?) {
    await checkRejected(operation, expected, message, false);
}
export async function doesNotReject(operation, expected?, message?) {
    await checkRejected(operation, expected, message, true);
}

// The tracker records calls without changing the wrapped function's receiver or return value.
export class CallTracker {
    #checks = [];
    #tracked = new WeakMap();

    #get(tracked) {
        const check = WeakMapPrototypeGet(this.#tracked, tracked);
        if (!check) throw invalidArgValue('tracked', tracked, 'is not a tracked function');
        return check;
    }

    calls(fn?, expected = 1) {
        if (process._exiting)
            throw codedError(Error, 'ERR_UNAVAILABLE_DURING_EXIT', 'Cannot call function during process exit');
        if (typeof fn === 'number') {
            expected = fn;
            fn = undefined;
        }
        fn ??= function () {};
        validateUint32(expected, 'expected', true);
        if (typeof fn !== 'function') throw invalidArgType('fn', 'of type function', fn);
        const check = { expected, name: fn.name || 'calls', stack: new Error(), calls: [] };
        const tracked = new Proxy(fn, {
            apply(target, thisArg, args) {
                ArrayPrototypePush(check.calls, ObjectFreeze({
                    thisArg, arguments: ObjectFreeze(ArrayPrototypeSlice(args)),
                }));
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
            if (calls.length !== expected) ArrayPrototypePush(errors, {
                message: 'Expected the ' + name + ' function to be executed ' + expected +
                    ' time(s) but was executed ' + calls.length + ' time(s).',
                actual: calls.length, expected, operator: name, stack,
            });
        }
        return errors;
    }

    verify() {
        const details = this.report();
        if (details.length !== 0) throw new AssertionError({
            message: details.length === 1 ? details[0].message :
                'Functions were not called the expected number of times',
            details,
            stackStartFn: CallTracker.prototype.verify,
        });
    }
}

export function Assert(options?) {
    if (!new.target) throw codedError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED',
        "Cannot call 'Assert' without 'new'");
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
