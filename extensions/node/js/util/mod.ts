import { commonjsBuiltin } from 'tuki:core/ops';
import { deepEqual as compareDeep } from 'tuki:node/comparisons';
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType, invalidArgValue, quoteString } from 'tuki:node/errors';
import { consoleColorsEnabled, parseEnvEntries, queueNextTick } from 'tuki:node/ops';
import { MIMEType, MIMEParams } from 'tuki:node/mime';
import { TextDecoder, TextEncoder } from 'tuki:encoding/mod';

const {
    String: StringCtor,
    Error: ErrorCtor,
    TypeError: TypeErrorCtor,
    Date: DateCtor,
    RegExp: RegExpCtor,
    Set: SetCtor,
    ArrayIsArray,
    ArrayPrototypeJoin,
    ArrayPrototypePush,
    ObjectIs,
    ObjectGetOwnPropertyDescriptor,
    ObjectGetOwnPropertyDescriptors,
    ObjectPrototypeHasOwnProperty,
    StringPrototypeRepeat,
    StringPrototypeIncludes,
    StringPrototypeStartsWith,
    FunctionPrototypeSymbolHasInstance,
    ErrorIsError,
    ErrorPrototypeToString,
    DatePrototypeGetTime,
    DatePrototypeToISOString,
    RegExpPrototypeToString,
    RegExpPrototypeExec,
    MapPrototypeEntries,
    MapPrototypeGetSize,
    MapIteratorPrototypeNext,
    SetPrototypeAdd,
    SetPrototypeHas,
    SetPrototypeDelete,
    SetPrototypeValues,
    SetPrototypeGetSize,
    SetIteratorPrototypeNext,
    ReflectOwnKeys,
    JSONStringify,
    MathMin,
    NumberIsNaN,
    Number: NumberCtor,
    NumberParseFloat,
    NumberParseInt,
    ObjectGetPrototypeOf,
    StringPrototypeCharCodeAt,
    StringPrototypeSlice,
    SymbolToPrimitive,
} = primordials;

const defaultColors = consoleColorsEnabled();

const identifierPattern = /^[a-zA-Z_$][\w$]*$/;
const ansiPattern = /\x1b\[[0-9;]*m/g;

const styles = {
    __proto__: null,
    string: [32, 39],
    number: [33, 39],
    bigint: [33, 39],
    boolean: [33, 39],
    undefined: [90, 39],
    null: [1, 22],
    symbol: [32, 39],
    special: [36, 39],
    regexp: [31, 39],
    date: [35, 39],
};

function isError(value) {
    return ErrorIsError
        ? ErrorIsError(value)
        : FunctionPrototypeSymbolHasInstance(ErrorCtor, value);
}

function collectionSize(getSize, value) {
    try {
        return getSize(value);
    } catch {
        return undefined;
    }
}

function visibleLength(text) {
    ansiPattern.lastIndex = 0;

    let length = text.length;
    let match;

    while ((match = RegExpPrototypeExec(ansiPattern, text)) !== null) {
        length -= match[0].length;
    }

    return length;
}

function inspect(
    value,
    { depth = 2, colors = defaultColors, breakLength = 80, maxArrayLength = 100 } = {},
) {
    colors ??= defaultColors;

    const seen = new SetCtor();

    function style(text, type) {
        if (!colors || !styles[type]) {
            return text;
        }

        const codes = styles[type];

        return `\x1b[${codes[0]}m${text}\x1b[${codes[1]}m`;
    }

    function indent(level) {
        return StringPrototypeRepeat('  ', level);
    }

    function formatKey(key) {
        if (typeof key === 'symbol') {
            return `[${style(StringCtor(key), 'symbol')}]`;
        }

        return RegExpPrototypeExec(identifierPattern, key) !== null
            ? key
            : style(quoteString(key), 'string');
    }

    function group(open, close, entries, level) {
        if (entries.length === 0) {
            return `${open}${close}`;
        }

        const inline = `${open} ${ArrayPrototypeJoin(entries, ', ')} ${close}`;

        if (
            !StringPrototypeIncludes(inline, '\n') &&
            visibleLength(inline) + indent(level).length <= breakLength
        ) {
            return inline;
        }

        const padding = indent(level + 1);
        let result = `${open}\n`;

        for (let i = 0; i < entries.length; i++) {
            if (i !== 0) {
                result += ',\n';
            }

            result += padding + entries[i];
        }

        return `${result}\n${indent(level)}${close}`;
    }

    function formatProperty(descriptor, level) {
        if (ObjectPrototypeHasOwnProperty(descriptor, 'value')) {
            return format(descriptor.value, level);
        }

        const get = ObjectPrototypeHasOwnProperty(descriptor, 'get') && descriptor.get;

        const set = ObjectPrototypeHasOwnProperty(descriptor, 'set') && descriptor.set;

        if (get && set) {
            return style('[Getter/Setter]', 'special');
        }

        if (get) {
            return style('[Getter]', 'special');
        }

        return style('[Setter]', 'special');
    }

    function format(value, level) {
        if (value === null) {
            return style('null', 'null');
        }

        switch (typeof value) {
            case 'undefined':
                return style('undefined', 'undefined');

            case 'string':
                return style(quoteString(value), 'string');

            case 'number':
                return style(ObjectIs(value, -0) ? '-0' : StringCtor(value), 'number');

            case 'bigint':
                return style(`${value}n`, 'bigint');

            case 'boolean':
                return style(StringCtor(value), 'boolean');

            case 'symbol':
                return style(StringCtor(value), 'symbol');

            case 'function': {
                const descriptor = ObjectGetOwnPropertyDescriptor(value, 'name');

                const name =
                    descriptor && ObjectPrototypeHasOwnProperty(descriptor, 'value')
                        ? descriptor.value
                        : undefined;

                return style(
                    typeof name === 'string' && name
                        ? `[Function: ${name}]`
                        : '[Function (anonymous)]',
                    'special',
                );
            }
        }

        if (isError(value)) {
            const message = ErrorPrototypeToString(value);
            const stack = value.stack;

            if (typeof stack !== 'string' || !stack) {
                return message;
            }

            return StringPrototypeStartsWith(stack, message) ? stack : `${message}\n${stack}`;
        }

        if (FunctionPrototypeSymbolHasInstance(DateCtor, value)) {
            const time = DatePrototypeGetTime(value);

            return style(
                NumberIsNaN(time) ? 'Invalid Date' : DatePrototypeToISOString(value),
                'date',
            );
        }

        if (FunctionPrototypeSymbolHasInstance(RegExpCtor, value)) {
            return style(RegExpPrototypeToString(value), 'regexp');
        }

        if (SetPrototypeHas(seen, value)) {
            return style('[Circular]', 'special');
        }

        if (depth !== null && level > depth) {
            return style(ArrayIsArray(value) ? '[Array]' : '[Object]', 'special');
        }

        SetPrototypeAdd(seen, value);

        try {
            // Arrays
            if (ArrayIsArray(value)) {
                const entries = [];

                const length = MathMin(value.length, maxArrayLength ?? Infinity);

                for (let i = 0; i < length; i++) {
                    const descriptor = ObjectGetOwnPropertyDescriptor(value, i);

                    ArrayPrototypePush(
                        entries,
                        descriptor
                            ? formatProperty(descriptor, level + 1)
                            : style('<empty>', 'special'),
                    );
                }

                if (value.length > length) {
                    ArrayPrototypePush(entries, `... ${value.length - length} more items`);
                }

                return group('[', ']', entries, level);
            }

            // Maps
            const mapSize = collectionSize(MapPrototypeGetSize, value);

            if (mapSize !== undefined) {
                const entries = [];
                const iterator = MapPrototypeEntries(value);
                const limit = maxArrayLength ?? Infinity;

                while (entries.length < limit) {
                    const next = MapIteratorPrototypeNext(iterator);

                    if (next.done) {
                        break;
                    }

                    const pair = next.value;

                    ArrayPrototypePush(
                        entries,
                        `${format(pair[0], level + 1)} => ${format(pair[1], level + 1)}`,
                    );
                }

                if (mapSize > entries.length) {
                    ArrayPrototypePush(entries, `... ${mapSize - entries.length} more items`);
                }

                return group(`Map(${mapSize}) {`, '}', entries, level);
            }

            // Sets
            const setSize = collectionSize(SetPrototypeGetSize, value);

            if (setSize !== undefined) {
                const entries = [];
                const iterator = SetPrototypeValues(value);
                const limit = maxArrayLength ?? Infinity;

                while (entries.length < limit) {
                    const next = SetIteratorPrototypeNext(iterator);

                    if (next.done) {
                        break;
                    }

                    ArrayPrototypePush(entries, format(next.value, level + 1));
                }

                if (setSize > entries.length) {
                    ArrayPrototypePush(entries, `... ${setSize - entries.length} more items`);
                }

                return group(`Set(${setSize}) {`, '}', entries, level);
            }

            // Objects
            const descriptors: Record<PropertyKey, PropertyDescriptor> =
                ObjectGetOwnPropertyDescriptors(value);

            const keys = ReflectOwnKeys(descriptors);
            const entries = [];

            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                const descriptor = descriptors[key];

                if (!descriptor.enumerable) {
                    continue;
                }

                ArrayPrototypePush(
                    entries,
                    `${formatKey(key)}: ${formatProperty(descriptor, level + 1)}`,
                );
            }

            return group('{', '}', entries, level);
        } finally {
            SetPrototypeDelete(seen, value);
        }
    }

    return format(value, 0);
}

const builtInConstructors = new SetCtor();

{
    const globalNames = ReflectOwnKeys(globalThis);

    for (let i = 0; i < globalNames.length; i++) {
        const name = globalNames[i];

        if (typeof name === 'string' && RegExpPrototypeExec(/^[A-Z][a-zA-Z0-9]+$/, name) !== null) {
            SetPrototypeAdd(builtInConstructors, name);
        }
    }
}

function returnFalse() {
    return false;
}

// Decides whether `%s` may call String() on an object, following Node's
// hasBuiltInToString(). Objects with user-defined conversions are inspected instead.
function hasBuiltInToString(value) {
    let hasOwnToString: (object: unknown, key: PropertyKey) => boolean =
        ObjectPrototypeHasOwnProperty;
    let hasOwnToPrimitive: (object: unknown, key: PropertyKey) => boolean =
        ObjectPrototypeHasOwnProperty;

    if (typeof value.toString !== 'function') {
        if (typeof value[SymbolToPrimitive] !== 'function') {
            return true;
        }

        if (ObjectPrototypeHasOwnProperty(value, SymbolToPrimitive)) {
            return false;
        }

        hasOwnToString = returnFalse;
    } else if (ObjectPrototypeHasOwnProperty(value, 'toString')) {
        return false;
    } else if (typeof value[SymbolToPrimitive] !== 'function') {
        hasOwnToPrimitive = returnFalse;
    } else if (ObjectPrototypeHasOwnProperty(value, SymbolToPrimitive)) {
        return false;
    }

    let pointer = value;

    do {
        pointer = ObjectGetPrototypeOf(pointer);
    } while (
        !hasOwnToString(pointer, 'toString') &&
        !hasOwnToPrimitive(pointer, SymbolToPrimitive)
    );

    const descriptor = ObjectGetOwnPropertyDescriptor(pointer, 'constructor');

    return (
        descriptor !== undefined &&
        typeof descriptor.value === 'function' &&
        SetPrototypeHas(builtInConstructors, descriptor.value.name)
    );
}

function formatNumber(value: number): string {
    return ObjectIs(value, -0) ? '-0' : `${value}`;
}

function stringify(value) {
    try {
        return JSONStringify(value);
    } catch (error) {
        // JSON.stringify() reports cycles with a TypeError. Other errors, such as those
        // thrown by toJSON(), propagate like they do in Node.
        if (
            FunctionPrototypeSymbolHasInstance(TypeErrorCtor, error) &&
            StringPrototypeIncludes(`${error.message}`, 'ircular')
        ) {
            return '[Circular]';
        }

        throw error;
    }
}

function formatPlaceholder(code: number, value, inspectOptions): string | undefined {
    switch (code) {
        case 115: // s
            if (typeof value === 'number') {
                return formatNumber(value);
            }

            if (typeof value === 'bigint') {
                return `${value}n`;
            }

            if (typeof value !== 'object' || value === null || !hasBuiltInToString(value)) {
                return StringCtor(value);
            }

            return inspect(value, { ...inspectOptions, colors: false, depth: 0 });

        case 106: // j
            return stringify(value);

        case 100: // d
            if (typeof value === 'bigint') {
                return `${value}n`;
            }

            return typeof value === 'symbol' ? 'NaN' : formatNumber(NumberCtor(value));

        case 79: // O
            return inspect(value, inspectOptions);

        case 111: // o
            return inspect(value, { ...inspectOptions, depth: 4 });

        case 105: // i
            if (typeof value === 'bigint') {
                return `${value}n`;
            }

            return typeof value === 'symbol' ? 'NaN' : formatNumber(NumberParseInt(value));

        case 102: // f
            return typeof value === 'symbol' ? 'NaN' : formatNumber(NumberParseFloat(value));

        case 99: // c
            return '';

        default:
            return undefined;
    }
}

// Follows formatWithOptionsInternal() in Node's lib/internal/util/inspect.js.
function formatArguments(inspectOptions, args: unknown[]): string {
    const first = args[0];
    let index = 0;
    let result = '';
    let separator = '';

    if (typeof first === 'string') {
        if (args.length === 1) {
            return first;
        }

        let lastPosition = 0;

        for (let i = 0; i < first.length - 1; i++) {
            if (StringPrototypeCharCodeAt(first, i) !== 37) {
                continue;
            }

            const code = StringPrototypeCharCodeAt(first, ++i);

            if (index + 1 === args.length) {
                if (code === 37) {
                    result += StringPrototypeSlice(first, lastPosition, i);
                    lastPosition = i + 1;
                }

                continue;
            }

            if (code === 37) {
                result += StringPrototypeSlice(first, lastPosition, i);
                lastPosition = i + 1;

                continue;
            }

            const text = formatPlaceholder(code, args[index + 1], inspectOptions);

            if (text === undefined) {
                continue;
            }

            index++;

            if (lastPosition !== i - 1) {
                result += StringPrototypeSlice(first, lastPosition, i - 1);
            }

            result += text;
            lastPosition = i + 1;
        }

        if (lastPosition !== 0) {
            index++;
            separator = ' ';

            if (lastPosition < first.length) {
                result += StringPrototypeSlice(first, lastPosition);
            }
        }
    }

    while (index < args.length) {
        const value = args[index];

        result += separator;
        result += typeof value === 'string' ? value : inspect(value, inspectOptions);
        separator = ' ';
        index++;
    }

    return result;
}

function format(...args: unknown[]): string {
    return formatArguments(undefined, args);
}

function formatWithOptions(inspectOptions: object, ...args: unknown[]): string {
    if (inspectOptions === null || typeof inspectOptions !== 'object') {
        throw invalidArgType('inspectOptions', 'of type object', inspectOptions);
    }

    return formatArguments(inspectOptions, args);
}

const {
    ArrayBufferIsView,
    ArrayBufferByteLength,
    SharedArrayBufferByteLength,
    DataViewBuffer,
    TypedArrayTag,
    ObjectDefineProperty,
    ObjectSetPrototypeOf,
    ReflectApply,
    ReflectGetOwnPropertyDescriptor,
    Promise: PromiseCtor,
    PromiseResolve,
    PromisePrototypeThen,
    SymbolFor,
    ArrayPrototypeSlice,
    ObjectCreate,
    ObjectKeys,
    StringPrototypeIndexOf,
    StringPrototypeReplaceAll,
    BooleanPrototypeValueOf,
    NumberPrototypeValueOf,
    StringPrototypeValueOf,
    BigIntPrototypeValueOf,
    SymbolPrototypeValueOf,
    WeakSetPrototypeHas,
    RegExpSource,
    StringPrototypeToWellFormed,
    WeakMapPrototypeHas,
} = primordials;

export function parseEnv(content: string): Record<string, string> {
    if (typeof content !== 'string') throw invalidArgType('content', 'of type string', content);
    const entries = parseEnvEntries(content);
    const result = {};
    for (let i = 0; i < entries.length; i += 2) {
        ObjectDefineProperty(result, entries[i], {
            value: entries[i + 1],
            writable: true,
            enumerable: true,
            configurable: true,
        });
    }
    return result;
}

export function toUSVString(value: unknown): string {
    if (typeof value === 'symbol')
        throw new TypeErrorCtor('Cannot convert a Symbol value to a string');
    return StringPrototypeToWellFormed(StringCtor(value));
}

export function inherits(ctor: Function, superCtor: Function): void {
    if (typeof ctor !== 'function') throw invalidArgType('ctor', 'of type function', ctor);
    if (typeof superCtor !== 'function') {
        throw invalidArgType('superCtor', 'of type function', superCtor);
    }
    if (superCtor.prototype === undefined) {
        throw invalidArgType('superCtor.prototype', 'of type object', superCtor.prototype);
    }
    ObjectDefineProperty(ctor, 'super_', {
        value: superCtor,
        writable: true,
        configurable: true,
    });
    ObjectSetPrototypeOf(ctor.prototype, superCtor.prototype);
}

const customPromisify = SymbolFor('nodejs.util.promisify.custom');

function copyFunctionMetadata(target: Function, original: Function): void {
    ObjectSetPrototypeOf(target, ObjectGetPrototypeOf(original));
    const descriptors: PropertyDescriptorMap = ObjectGetOwnPropertyDescriptors(original);
    // Existing non-configurable properties cannot be replaced.
    const keys = ReflectOwnKeys(descriptors);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (ReflectGetOwnPropertyDescriptor(target, key)?.configurable === false) continue;
        if (key === 'prototype' || key === 'caller' || key === 'arguments') continue;
        ObjectDefineProperty(target, key, descriptors[key]);
    }
}

export function promisify(original: Function): Function {
    if (typeof original !== 'function') {
        throw invalidArgType('original', 'of type function', original);
    }
    const custom = original[customPromisify];
    if (custom !== undefined) {
        if (typeof custom !== 'function') {
            throw invalidArgType('util.promisify.custom', 'of type function', custom);
        }
        ObjectDefineProperty(custom, customPromisify, { value: custom, configurable: true });
        return custom;
    }
    function fn(this: unknown, ...args: unknown[]) {
        return new PromiseCtor((resolve, reject) => {
            ArrayPrototypePush(args, (error: unknown, value: unknown) => {
                if (error) reject(error);
                else resolve(value);
            });
            ReflectApply(original, this, args);
        });
    }
    copyFunctionMetadata(fn, original);
    ObjectDefineProperty(fn, customPromisify, { value: fn, configurable: true });
    return fn;
}
ObjectDefineProperty(promisify, 'custom', {
    value: customPromisify,
    enumerable: true,
    writable: true,
    configurable: true,
});

export function callbackify(original: Function): Function {
    if (typeof original !== 'function') {
        throw invalidArgType('original', 'of type function', original);
    }
    function callbackified(this: unknown, ...args: unknown[]) {
        const callback = args[args.length - 1];
        if (typeof callback !== 'function') {
            throw invalidArgType('last argument', 'of type function', callback);
        }
        args.length--;
        const receiver = this;
        const promise = ReflectApply(original, receiver, args);
        PromisePrototypeThen(
            PromiseResolve(promise),
            (value) => queueNextTick(() => ReflectApply(callback, receiver, [null, value])),
            (reason) => {
                if (!reason) {
                    const error = new ErrorCtor(
                        'Promise was rejected with falsy value',
                    ) as Error & {
                        code: string;
                        reason: unknown;
                    };
                    error.code = 'ERR_FALSY_VALUE_REJECTION';
                    error.reason = reason;
                    reason = error;
                }
                queueNextTick(() => ReflectApply(callback, receiver, [reason]));
            },
        );
    }
    copyFunctionMetadata(callbackified, original);
    ObjectDefineProperty(callbackified, 'length', {
        value: original.length + 1,
        configurable: true,
    });
    ObjectDefineProperty(callbackified, 'name', {
        value: original.name + 'Callbackified',
        configurable: true,
    });
    return callbackified;
}

const vtPattern =
    /[\x1b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

export function stripVTControlCharacters(value: string): string {
    if (typeof value !== 'string') throw invalidArgType('str', 'of type string', value);
    // Do not invoke a user-replaced RegExp.prototype[Symbol.replace].
    vtPattern.lastIndex = 0;
    let start = 0;
    let output = '';
    let match;
    while ((match = RegExpPrototypeExec(vtPattern, value)) !== null) {
        output += StringPrototypeSlice(value, start, match.index);
        start = match.index + match[0].length;
    }
    return output + StringPrototypeSlice(value, start);
}

function brand(check: Function | undefined, value: unknown): boolean {
    if (check === undefined) return false;
    try {
        check(value);
        return true;
    } catch {
        return false;
    }
}

function typedArray(name: string) {
    return (value: unknown) => TypedArrayTag(value) === name;
}

function isArrayBuffer(value: unknown): boolean {
    return brand(ArrayBufferByteLength, value);
}

function isSharedArrayBuffer(value: unknown): boolean {
    return brand(SharedArrayBufferByteLength, value);
}

function isTypedArray(value: unknown): boolean {
    return TypedArrayTag(value) !== undefined;
}

// Only checks with real ECMAScript brand operations are exposed. V8-specific
// predicates are deliberately absent rather than approximated with instanceof.
export const types = {
    isAnyArrayBuffer: (value: unknown) => isArrayBuffer(value) || isSharedArrayBuffer(value),
    isArrayBuffer,
    isArrayBufferView: ArrayBufferIsView,
    isSharedArrayBuffer,
    isTypedArray,
    isDataView: (value: unknown) => brand(DataViewBuffer, value),
    isDate: (value: unknown) => brand(DatePrototypeGetTime, value),
    isMap: (value: unknown) => brand(MapPrototypeGetSize, value),
    isSet: (value: unknown) => brand(SetPrototypeGetSize, value),
    isWeakMap: (value: unknown) => brand((object) => WeakMapPrototypeHas(object, types), value),
    isWeakSet: (value: unknown) => brand((object) => WeakSetPrototypeHas(object, types), value),
    isRegExp: (value: unknown) => brand(RegExpSource, value),
    isBooleanObject: (value: unknown) =>
        typeof value === 'object' && value !== null && brand(BooleanPrototypeValueOf, value),
    isNumberObject: (value: unknown) =>
        typeof value === 'object' && value !== null && brand(NumberPrototypeValueOf, value),
    isStringObject: (value: unknown) =>
        typeof value === 'object' && value !== null && brand(StringPrototypeValueOf, value),
    isBigIntObject: (value: unknown) =>
        typeof value === 'object' && value !== null && brand(BigIntPrototypeValueOf, value),
    isSymbolObject: (value: unknown) =>
        typeof value === 'object' && value !== null && brand(SymbolPrototypeValueOf, value),
    isBoxedPrimitive(value: unknown) {
        return (
            types.isBooleanObject(value) ||
            types.isNumberObject(value) ||
            types.isStringObject(value) ||
            types.isBigIntObject(value) ||
            types.isSymbolObject(value)
        );
    },
    isNativeError: isError,
    isInt8Array: typedArray('Int8Array'),
    isUint8Array: typedArray('Uint8Array'),
    isUint8ClampedArray: typedArray('Uint8ClampedArray'),
    isInt16Array: typedArray('Int16Array'),
    isUint16Array: typedArray('Uint16Array'),
    isInt32Array: typedArray('Int32Array'),
    isUint32Array: typedArray('Uint32Array'),
    isFloat16Array: typedArray('Float16Array'),
    isFloat32Array: typedArray('Float32Array'),
    isFloat64Array: typedArray('Float64Array'),
    isBigInt64Array: typedArray('BigInt64Array'),
    isBigUint64Array: typedArray('BigUint64Array'),
};

interface ParseOption {
    type: 'string' | 'boolean';
    short?: string;
    multiple?: boolean;
    default?: string | boolean | (string | boolean)[];
}

interface ParseArgsConfig {
    args?: string[];
    options?: Record<string, ParseOption>;
    strict?: boolean;
    allowPositionals?: boolean;
    allowNegative?: boolean;
    tokens?: boolean;
}

export function parseArgs(config: ParseArgsConfig = {}) {
    if (config === null || typeof config !== 'object') {
        throw invalidArgType('config', 'of type object', config);
    }
    const args =
        config.args ??
        ArrayPrototypeSlice(
            (commonjsBuiltin('node:process').default as { argv: string[] }).argv,
            2,
        );
    if (!ArrayIsArray(args)) throw invalidArgType('args', 'an instance of Array', args);
    const definitions = config.options ?? ObjectCreate(null);
    if (typeof definitions !== 'object' || definitions === null || ArrayIsArray(definitions)) {
        throw invalidArgType('options', 'of type object', definitions);
    }
    const strict = config.strict ?? true;
    const allowPositionals = config.allowPositionals ?? !strict;
    const allowNegative = config.allowNegative ?? false;
    const includeTokens = config.tokens ?? false;
    const flags = [
        ['strict', strict],
        ['allowPositionals', allowPositionals],
        ['allowNegative', allowNegative],
        ['tokens', includeTokens],
    ];
    for (let i = 0; i < flags.length; i++) {
        if (typeof flags[i][1] !== 'boolean')
            throw invalidArgType(flags[i][0] as string, 'of type boolean', flags[i][1]);
    }

    const values = ObjectCreate(null);
    const positionals: string[] = [];
    const tokens: object[] = [];
    const shorts = ObjectCreate(null);
    const names = ObjectKeys(definitions);

    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        const option = definitions[name];
        if (option === null || typeof option !== 'object') {
            throw invalidArgType('options.' + name, 'of type object', option);
        }
        if (option.type !== 'string' && option.type !== 'boolean') {
            throw invalidArgValue(
                'options.' + name + '.type',
                option.type,
                'must be string or boolean',
            );
        }
        if (option.short !== undefined) {
            if (typeof option.short !== 'string' || option.short.length !== 1) {
                throw invalidArgValue(
                    'options.' + name + '.short',
                    option.short,
                    'must be one character',
                );
            }
            shorts[option.short] = name;
        }
        if (option.multiple !== undefined && typeof option.multiple !== 'boolean') {
            throw invalidArgType(
                'options.' + name + '.multiple',
                'of type boolean',
                option.multiple,
            );
        }
    }

    function definition(name: string): ParseOption | undefined {
        return ObjectPrototypeHasOwnProperty(definitions, name) ? definitions[name] : undefined;
    }

    function fail(code: string, message: string): never {
        throw codedError(TypeErrorCtor, code, message);
    }

    function setOption(
        name: string,
        rawName: string,
        index: number,
        value: string | undefined,
        inlineValue: boolean | undefined,
        negative = false,
    ) {
        const option = definition(name);
        if (strict && option === undefined) {
            fail('ERR_PARSE_ARGS_UNKNOWN_OPTION', 'Unknown option ' + rawName);
        }
        if (
            strict &&
            ((option?.type === 'string' && value === undefined) ||
                (option?.type === 'boolean' && value !== undefined))
        ) {
            fail('ERR_PARSE_ARGS_INVALID_OPTION_VALUE', 'Invalid value for ' + rawName);
        }
        const result = value === undefined ? !negative : value;
        if (option?.multiple) {
            if (!ObjectPrototypeHasOwnProperty(values, name)) values[name] = [];
            ArrayPrototypePush(values[name], result);
        } else {
            values[name] = result;
        }
        if (includeTokens)
            ArrayPrototypePush(tokens, {
                kind: 'option',
                name,
                rawName,
                index,
                value,
                inlineValue,
            });
    }

    let terminated = false;
    for (let i = 0; i < args.length; i++) {
        const argument = args[i];
        if (typeof argument !== 'string')
            throw invalidArgType('args[' + i + ']', 'of type string', argument);
        if (!terminated && argument === '--') {
            terminated = true;
            if (includeTokens) ArrayPrototypePush(tokens, { kind: 'option-terminator', index: i });
            continue;
        }
        if (!terminated && StringPrototypeStartsWith(argument, '--')) {
            const index = i;
            const equal = StringPrototypeIndexOf(argument, '=', 2);
            const rawName = equal === -1 ? argument : StringPrototypeSlice(argument, 0, equal);
            let name = StringPrototypeSlice(rawName, 2);
            const negative =
                allowNegative &&
                StringPrototypeStartsWith(name, 'no-') &&
                (definition(StringPrototypeSlice(name, 3))?.type === 'boolean' ||
                    (!strict && definition(StringPrototypeSlice(name, 3)) === undefined));
            if (negative) name = StringPrototypeSlice(name, 3);
            let value: string | undefined;
            let inline: boolean | undefined;
            if (equal !== -1) {
                value = StringPrototypeSlice(argument, equal + 1);
                inline = true;
            } else if (definition(name)?.type === 'string' && i + 1 < args.length) {
                const next = args[i + 1];
                if (strict && next.length > 1 && StringPrototypeStartsWith(next, '-')) {
                    fail('ERR_PARSE_ARGS_INVALID_OPTION_VALUE', 'Ambiguous value for ' + rawName);
                }
                value = args[++i];
                inline = false;
            }
            setOption(name, rawName, index, value, inline, negative);
            continue;
        }
        if (!terminated && argument.length > 1 && argument[0] === '-') {
            const index = i;
            for (let j = 1; j < argument.length; j++) {
                const short = argument[j];
                const rawName = '-' + short;
                const name = shorts[short] ?? short;
                if (definition(name)?.type === 'string') {
                    let value: string | undefined;
                    let inline: boolean | undefined;
                    if (j + 1 < argument.length) {
                        value = StringPrototypeSlice(argument, j + 1);
                        inline = true;
                    } else if (i + 1 < args.length) {
                        if (
                            strict &&
                            args[i + 1].length > 1 &&
                            StringPrototypeStartsWith(args[i + 1], '-')
                        ) {
                            fail(
                                'ERR_PARSE_ARGS_INVALID_OPTION_VALUE',
                                'Ambiguous value for ' + rawName,
                            );
                        }
                        value = args[++i];
                        inline = false;
                    }
                    setOption(name, rawName, index, value, inline);
                    break;
                }
                setOption(name, rawName, index, undefined, undefined);
            }
            continue;
        }
        if (!allowPositionals)
            fail('ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL', 'Unexpected argument ' + argument);
        ArrayPrototypePush(positionals, argument);
        if (includeTokens)
            ArrayPrototypePush(tokens, { kind: 'positional', index: i, value: argument });
    }

    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        const option = definitions[name];
        if (!ObjectPrototypeHasOwnProperty(values, name) && option.default !== undefined) {
            values[name] = option.default;
        }
    }
    return includeTokens ? { values, positionals, tokens } : { values, positionals };
}

const textStyles = {
    __proto__: null,
    reset: [0, 0],
    bold: [1, 22],
    dim: [2, 22],
    italic: [3, 23],
    underline: [4, 24],
    blink: [5, 25],
    inverse: [7, 27],
    hidden: [8, 28],
    strikethrough: [9, 29],
    doubleunderline: [21, 24],
    black: [30, 39],
    red: [31, 39],
    green: [32, 39],
    yellow: [33, 39],
    blue: [34, 39],
    magenta: [35, 39],
    cyan: [36, 39],
    white: [37, 39],
    gray: [90, 39],
    grey: [90, 39],
    redBright: [91, 39],
    greenBright: [92, 39],
    yellowBright: [93, 39],
    blueBright: [94, 39],
    magentaBright: [95, 39],
    cyanBright: [96, 39],
    whiteBright: [97, 39],
    blackBright: [90, 39],
    bgBlack: [40, 49],
    bgRed: [41, 49],
    bgGreen: [42, 49],
    bgYellow: [43, 49],
    bgBlue: [44, 49],
    bgMagenta: [45, 49],
    bgCyan: [46, 49],
    bgWhite: [47, 49],
    bgGray: [100, 49],
    bgGrey: [100, 49],
    bgRedBright: [101, 49],
    bgGreenBright: [102, 49],
    bgYellowBright: [103, 49],
    bgBlueBright: [104, 49],
    bgMagentaBright: [105, 49],
    bgCyanBright: [106, 49],
    bgWhiteBright: [107, 49],
    bgBlackBright: [100, 49],
};

export function styleText(
    format: string | string[],
    text: string,
    options: { validateStream?: boolean } = {},
): string {
    if (typeof text !== 'string') throw invalidArgType('text', 'of type string', text);
    const formats = ArrayIsArray(format) ? format : [format];
    for (let i = 0; i < formats.length; i++) {
        if (
            typeof formats[i] !== 'string' ||
            !ObjectPrototypeHasOwnProperty(textStyles, formats[i])
        ) {
            throw invalidArgValue('format', formats[i], 'is not a supported style');
        }
    }
    if (options.validateStream !== false && !consoleColorsEnabled()) return text;
    for (let i = formats.length - 1; i >= 0; i--) {
        const codes = textStyles[formats[i]];
        const open = '\x1b[' + codes[0] + 'm';
        const close = '\x1b[' + codes[1] + 'm';
        text = open + StringPrototypeReplaceAll(text, close, open) + close;
    }
    return text;
}

export function isDeepStrictEqual(
    actual: unknown,
    expected: unknown,
    skipPrototype: boolean | { skipPrototype?: boolean } = false,
): boolean {
    return compareDeep(
        actual,
        expected,
        true,
        skipPrototype === true ||
            (typeof skipPrototype === 'object' && skipPrototype?.skipPrototype === true),
    );
}

export {
    format,
    formatWithOptions,
    inspect,
    TextDecoder,
    TextEncoder,
    isError,
    MIMEType,
    MIMEParams,
};

// Like Node, the default export holds the same functions as the named exports.
export default {
    format,
    formatWithOptions,
    inspect,
    TextDecoder,
    TextEncoder,
    isError,
    MIMEType,
    MIMEParams,
    isDeepStrictEqual,
    toUSVString,
    inherits,
    promisify,
    callbackify,
    stripVTControlCharacters,
    types,
    parseEnv,
    parseArgs,
    styleText,
};
