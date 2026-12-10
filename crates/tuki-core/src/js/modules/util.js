import { primordials } from 'tuki:core/primordials';

const {
    String: StringCtor,
    Error: ErrorCtor,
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
} = primordials;

const defaultColors = !Tuki.noColor;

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

    while (
        (match = RegExpPrototypeExec(ansiPattern, text)) !== null
    ) {
        length -= match[0].length;
    }

    return length;
}

function quote(value) {
    const json = JSONStringify(value);
    let result = "'";

    for (let i = 1; i < json.length - 1; i++) {
        const ch = json[i];

        if (ch === '\\') {
            const next = json[++i];
            result += next === '"' ? '"' : '\\' + next;
        } else if (ch === "'") {
            result += "\\'";
        } else {
            result += ch;
        }
    }

    return result + "'";
}

function inspect(value, {
    depth = 2,
    colors = defaultColors,
    breakLength = 80,
    maxArrayLength = 100,
} = {}) {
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
            : style(quote(key), 'string');
    }

    function group(open, close, entries, level) {
        if (entries.length === 0) {
            return `${open}${close}`;
        }

        const inline =
            `${open} ${ArrayPrototypeJoin(entries, ', ')} ${close}`;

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
        if (
            ObjectPrototypeHasOwnProperty(descriptor, 'value')
        ) {
            return format(descriptor.value, level);
        }

        const get =
            ObjectPrototypeHasOwnProperty(descriptor, 'get') &&
            descriptor.get;

        const set =
            ObjectPrototypeHasOwnProperty(descriptor, 'set') &&
            descriptor.set;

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
                return style(quote(value), 'string');

            case 'number':
                return style(
                    ObjectIs(value, -0)
                        ? '-0'
                        : StringCtor(value),
                    'number'
                );

            case 'bigint':
                return style(`${value}n`, 'bigint');

            case 'boolean':
                return style(StringCtor(value), 'boolean');

            case 'symbol':
                return style(StringCtor(value), 'symbol');

            case 'function': {
                const descriptor =
                    ObjectGetOwnPropertyDescriptor(value, 'name');

                const name = descriptor &&
                    ObjectPrototypeHasOwnProperty(descriptor, 'value')
                    ? descriptor.value
                    : undefined;

                return style(
                    typeof name === 'string' && name
                        ? `[Function: ${name}]`
                        : '[Function (anonymous)]',
                    'special'
                );
            }
        }

        if (isError(value)) {
            const message = ErrorPrototypeToString(value);
            const stack = value.stack;

            if (typeof stack !== 'string' || !stack) {
                return message;
            }

            return StringPrototypeStartsWith(stack, message)
                ? stack
                : `${message}\n${stack}`;
        }

        if (
            FunctionPrototypeSymbolHasInstance(DateCtor, value)
        ) {
            const time = DatePrototypeGetTime(value);

            return style(
                NumberIsNaN(time)
                    ? 'Invalid Date'
                    : DatePrototypeToISOString(value),
                'date'
            );
        }

        if (
            FunctionPrototypeSymbolHasInstance(RegExpCtor, value)
        ) {
            return style(
                RegExpPrototypeToString(value),
                'regexp'
            );
        }

        if (SetPrototypeHas(seen, value)) {
            return style('[Circular]', 'special');
        }

        if (depth !== null && level > depth) {
            return style(
                ArrayIsArray(value) ? '[Array]' : '[Object]',
                'special'
            );
        }

        SetPrototypeAdd(seen, value);

        try {
            // Arrays
            if (ArrayIsArray(value)) {
                const entries = [];

                const length = MathMin(
                    value.length,
                    maxArrayLength ?? Infinity
                );

                for (let i = 0; i < length; i++) {
                    const descriptor =
                        ObjectGetOwnPropertyDescriptor(value, i);

                    ArrayPrototypePush(
                        entries,
                        descriptor
                            ? formatProperty(descriptor, level + 1)
                            : style('<empty>', 'special')
                    );
                }

                if (value.length > length) {
                    ArrayPrototypePush(
                        entries,
                        `... ${value.length - length} more items`
                    );
                }

                return group('[', ']', entries, level);
            }

            // Maps
            const mapSize = collectionSize(
                MapPrototypeGetSize,
                value
            );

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
                        `${format(pair[0], level + 1)} => ${format(pair[1], level + 1)
                        }`
                    );
                }

                if (mapSize > entries.length) {
                    ArrayPrototypePush(
                        entries,
                        `... ${mapSize - entries.length} more items`
                    );
                }

                return group(
                    `Map(${mapSize}) {`,
                    '}',
                    entries,
                    level
                );
            }

            // Sets
            const setSize = collectionSize(
                SetPrototypeGetSize,
                value
            );

            if (setSize !== undefined) {
                const entries = [];
                const iterator = SetPrototypeValues(value);
                const limit = maxArrayLength ?? Infinity;

                while (entries.length < limit) {
                    const next = SetIteratorPrototypeNext(iterator);

                    if (next.done) {
                        break;
                    }

                    ArrayPrototypePush(
                        entries,
                        format(next.value, level + 1)
                    );
                }

                if (setSize > entries.length) {
                    ArrayPrototypePush(
                        entries,
                        `... ${setSize - entries.length} more items`
                    );
                }

                return group(
                    `Set(${setSize}) {`,
                    '}',
                    entries,
                    level
                );
            }

            // Objects
            const descriptors =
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
                    `${formatKey(key)}: ${formatProperty(descriptor, level + 1)
                    }`
                );
            }

            return group('{', '}', entries, level);
        } finally {
            SetPrototypeDelete(seen, value);
        }
    }

    return format(value, 0);
}

export { inspect };