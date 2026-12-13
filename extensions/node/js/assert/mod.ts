import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType } from 'tuki:node/errors';
import { deepEqual as compare } from 'tuki:node/comparisons';
import { inspect } from 'node:util';

const {
    Error,
    TypeError,
    ObjectIs,
    ObjectAssign,
    ObjectDefineProperty,
    ObjectKeys,
    FunctionPrototypeSymbolHasInstance,
    ReflectApply,
    RegExpSource,
    RegExpPrototypeExec,
    String: StringCtor,
    PromiseResolve,
    ErrorIsError,
} = primordials;

export class AssertionError extends Error {
    actual: unknown;
    expected: unknown;
    operator: string;
    generatedMessage: boolean;
    code = 'ERR_ASSERTION';

    constructor(
        options: {
            actual?: unknown;
            expected?: unknown;
            operator?: string;
            message?: string;
            stackStartFn?: Function;
        } = {},
    ) {
        const generated = options.message === undefined;
        super(
            generated
                ? 'Expected ' +
                      inspect(options.actual, { colors: false }) +
                      ' ' +
                      (options.operator ?? '==') +
                      ' ' +
                      inspect(options.expected, { colors: false })
                : StringCtor(options.message),
        );
        this.name = 'AssertionError';
        this.actual = options.actual;
        this.expected = options.expected;
        this.operator = options.operator ?? 'fail';
        this.generatedMessage = generated;
    }
}

function failure(actual, expected, operator, message?): never {
    if (ErrorIsError?.(message)) throw message;
    throw new AssertionError({ actual, expected, operator, message });
}

export function ok(value?: unknown, message?: string | Error): asserts value {
    if (!value) failure(value, true, '==', message);
}
export function fail(message?: string | Error): never {
    failure(undefined, undefined, 'fail', message ?? 'Failed');
}
export function equal(actual, expected, message?) {
    if (actual != expected && !(actual !== actual && expected !== expected))
        failure(actual, expected, '==', message);
}
export function notEqual(actual, expected, message?) {
    if (actual == expected || (actual !== actual && expected !== expected))
        failure(actual, expected, '!=', message);
}
export function strictEqual(actual, expected, message?) {
    if (!ObjectIs(actual, expected)) failure(actual, expected, 'strictEqual', message);
}
export function notStrictEqual(actual, expected, message?) {
    if (ObjectIs(actual, expected)) failure(actual, expected, 'notStrictEqual', message);
}
export function deepEqual(actual, expected, message?) {
    if (!compare(actual, expected, false)) failure(actual, expected, 'deepEqual', message);
}
export function notDeepEqual(actual, expected, message?) {
    if (compare(actual, expected, false)) failure(actual, expected, 'notDeepEqual', message);
}
export function deepStrictEqual(actual, expected, message?) {
    if (!compare(actual, expected)) failure(actual, expected, 'deepStrictEqual', message);
}
export function notDeepStrictEqual(actual, expected, message?) {
    if (compare(actual, expected)) failure(actual, expected, 'notDeepStrictEqual', message);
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
    if (typeof value !== 'string' || !matchesRegex(regexp, value))
        failure(value, regexp, 'match', message);
}
export function doesNotMatch(value, regexp, message?) {
    if (!isRegExp(regexp)) throw invalidArgType('regexp', 'an instance of RegExp', regexp);
    if (typeof value !== 'string' || matchesRegex(regexp, value))
        failure(value, regexp, 'doesNotMatch', message);
}
export function ifError(error) {
    if (error !== null && error !== undefined)
        failure(error, null, 'ifError', 'ifError got unwanted exception: ' + StringCtor(error));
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

const methods = {
    AssertionError,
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
const assert = ObjectAssign(ok, methods);
export const strict = ObjectAssign(
    function strict(value?: unknown, message?: string | Error) {
        ok(value, message);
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
