import { primordials } from 'tuki:core/primordials';
import { invalidArgType, quoteString } from 'tuki:node/errors';
import { consoleColorsEnabled } from 'tuki:node/ops';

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

export { format, formatWithOptions, inspect };

// Like Node, the default export holds the same functions as the named exports.
export default { format, formatWithOptions, inspect };
