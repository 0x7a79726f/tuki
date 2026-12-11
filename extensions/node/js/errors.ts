// Node.js error codes and argument validators, following lib/internal/errors.js and
// lib/internal/validators.js.

import { primordials } from 'tuki:core/primordials';

const {
    Error,
    RangeError,
    String,
    TypeError,
    ArrayIsArray,
    JSONStringify,
    MathAbs,
    NumberIsInteger,
    NumberIsNaN,
    ObjectIs,
    StringPrototypeIncludes,
    StringPrototypeIndexOf,
    StringPrototypeSlice,
} = primordials;

type ErrorConstructor = typeof Error | typeof TypeError | typeof RangeError;

export function codedError(Constructor: ErrorConstructor, code: string, message: string) {
    const error: Error & { code?: string } = new Constructor(message);

    error.code = code;

    return error;
}

function addNumericalSeparator(value: string): string {
    let result = '';
    let index = value.length;
    const start = value[0] === '-' ? 1 : 0;

    for (; index >= start + 4; index -= 3) {
        result = `_${StringPrototypeSlice(value, index - 3, index)}${result}`;
    }

    return `${StringPrototypeSlice(value, 0, index)}${result}`;
}

function quote(value: string): string {
    return StringPrototypeIndexOf(value, "'") === -1 ? `'${value}'` : JSONStringify(value);
}

// A subset of util.inspect() for the primitive values that validators report.
function inspectPrimitive(value: unknown): string {
    if (typeof value === 'string') {
        return quote(value);
    }

    if (ObjectIs(value, -0)) {
        return '-0';
    }

    if (typeof value === 'bigint') {
        return `${value}n`;
    }

    return String(value);
}

function determineSpecificType(value: unknown): string {
    if (value === null || value === undefined) {
        return String(value);
    }

    switch (typeof value) {
        case 'bigint':
            return `type bigint (${value}n)`;
        case 'number':
            return `type number (${inspectPrimitive(value)})`;
        case 'boolean':
            return `type boolean (${value})`;
        case 'symbol':
            return `type symbol (${String(value)})`;
        case 'function':
            return `function ${value.name}`;
        case 'object': {
            const name = value.constructor?.name;

            if (typeof name === 'string' && name !== '') {
                return `an instance of ${name}`;
            }

            return '[Object: null prototype] {}';
        }
        case 'string': {
            const text = value.length > 28 ? `${StringPrototypeSlice(value, 0, 25)}...` : value;

            return `type string (${quote(text)})`;
        }
        default:
            return `type ${typeof value}`;
    }
}

function subject(name: string): string {
    return `"${name}" ${StringPrototypeIncludes(name, '.') ? 'property' : 'argument'}`;
}

/** `expected` is the phrase after "must be", such as "of type number". */
export function invalidArgType(name: string, expected: string, value: unknown) {
    return codedError(
        TypeError,
        'ERR_INVALID_ARG_TYPE',
        `The ${subject(name)} must be ${expected}. Received ${determineSpecificType(value)}`,
    );
}

export function invalidArgValue(name: string, value: unknown, reason: string) {
    const kind = StringPrototypeIncludes(name, '.') ? 'property' : 'argument';

    return codedError(
        TypeError,
        'ERR_INVALID_ARG_VALUE',
        `The ${kind} '${name}' ${reason}. Received ${inspectPrimitive(value)}`,
    );
}

export function outOfRange(name: string, range: string, value: unknown) {
    let received: string;

    if (NumberIsInteger(value) && MathAbs(value as number) > 2 ** 32) {
        received = addNumericalSeparator(String(value));
    } else {
        received = inspectPrimitive(value);
    }

    return codedError(
        RangeError,
        'ERR_OUT_OF_RANGE',
        `The value of "${name}" is out of range. It must be ${range}. Received ${received}`,
    );
}

export function validateString(value: unknown, name: string): asserts value is string {
    if (typeof value !== 'string') {
        throw invalidArgType(name, 'of type string', value);
    }
}

export function validateBoolean(value: unknown, name: string): asserts value is boolean {
    if (typeof value !== 'boolean') {
        throw invalidArgType(name, 'of type boolean', value);
    }
}

export function validateFunction(value: unknown, name: string): asserts value is Function {
    if (typeof value !== 'function') {
        throw invalidArgType(name, 'of type function', value);
    }
}

export function validateObject(value: unknown, name: string): asserts value is object {
    if (value === null || typeof value !== 'object' || ArrayIsArray(value)) {
        throw invalidArgType(name, 'of type object', value);
    }
}

export function validateNumber(
    value: unknown,
    name: string,
    min?: number,
    max?: number,
): asserts value is number {
    if (typeof value !== 'number') {
        throw invalidArgType(name, 'of type number', value);
    }

    const bounded = min !== undefined || max !== undefined;

    if (
        (min !== undefined && value < min) ||
        (max !== undefined && value > max) ||
        (bounded && NumberIsNaN(value))
    ) {
        const lower = min !== undefined ? `>= ${min}` : '';
        const separator = min !== undefined && max !== undefined ? ' && ' : '';
        const upper = max !== undefined ? `<= ${max}` : '';

        throw outOfRange(name, `${lower}${separator}${upper}`, value);
    }
}

export function validateInteger(
    value: unknown,
    name: string,
    min = -9007199254740991,
    max = 9007199254740991,
): asserts value is number {
    if (typeof value !== 'number') {
        throw invalidArgType(name, 'of type number', value);
    }

    if (!NumberIsInteger(value)) {
        throw outOfRange(name, 'an integer', value);
    }

    if (value < min || value > max) {
        throw outOfRange(name, `>= ${min} && <= ${max}`, value);
    }
}

export function validateInt32(
    value: unknown,
    name: string,
    min = -2147483648,
    max = 2147483647,
): asserts value is number {
    validateInteger(value, name, min, max);
}

export function validateUint32(value: unknown, name: string): asserts value is number {
    validateInteger(value, name, 0, 4294967295);
}
