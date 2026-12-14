// Adapted from Node.js lib/internal/console/constructor.js and lib/internal/console/global.js.
// Copyright Node.js contributors. All rights reserved. MIT License.
//
// There are no stream objects behind the global console. It writes through a native
// operation instead, and constructed consoles write to the streams they receive.

import { formatWithOptions, inspect } from 'node:util';
import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType, invalidArgValue, validateInteger } from 'tuki:node/errors';
import { consoleColorsEnabled } from 'tuki:node/ops';
import { monotonicNow, print } from 'tuki:console/ops';

const {
    Map: MapCtor,
    String: StringCtor,
    TypeError: TypeErrorCtor,
    WeakMap: WeakMapCtor,
    ArrayBufferIsView,
    ArrayIsArray,
    ArrayPrototypeIncludes,
    ArrayPrototypeJoin,
    ArrayPrototypePush,
    ArrayPrototypeUnshift,
    FunctionPrototypeBind,
    MapIteratorPrototypeNext,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapPrototypeGet,
    MapPrototypeGetSize,
    MapPrototypeHas,
    MapPrototypeSet,
    MathFloor,
    MathMax,
    NumberPrototypeToFixed,
    ObjectDefineProperty,
    ObjectKeys,
    ObjectPrototypeHasOwnProperty,
    ReflectApply,
    ReflectConstruct,
    ReflectGetOwnPropertyDescriptor,
    ReflectOwnKeys,
    SetIteratorPrototypeNext,
    SetPrototypeGetSize,
    SetPrototypeValues,
    StringPrototypeCharCodeAt,
    StringPrototypeIncludes,
    StringPrototypeRepeat,
    StringPrototypeReplace,
    StringPrototypeSlice,
    StringPrototypeSplit,
    SymbolHasInstance,
    SymbolToStringTag,
    WeakMapPrototypeGet,
    WeakMapPrototypeHas,
    WeakMapPrototypeSet,
} = primordials;

const { captureStackTrace } = primordials.Error as ErrorConstructor & {
    captureStackTrace(target: object, constructor?: Function): void;
};

const kMaxGroupIndentation = 1000;

interface WritableLike {
    write(chunk: string): unknown;
    isTTY?: boolean;
    getColorDepth?: () => number;
}

interface ConsoleState {
    // Undefined streams write to the process through the native operation.
    stdout: WritableLike | undefined;
    stderr: WritableLike | undefined;
    ignoreErrors: boolean;
    colorMode: 'auto' | boolean;
    inspectOptions: Map<unknown, Record<string, unknown>> | undefined;
    groupIndentationWidth: number;
    groupIndentation: string;
    times: Map<string, number>;
    counts: Map<string, number>;
}

const states = new WeakMapCtor<object, ConsoleState>();

function stateOf(console: object): ConsoleState {
    const state = WeakMapPrototypeGet(states, console);

    if (state === undefined) {
        throw new TypeErrorCtor('Illegal invocation');
    }

    return state;
}

function emitWarning(message: string) {
    print(`Warning: ${message}`, true);
}

function writeToConsole(state: ConsoleState, useStdout: boolean, text: string) {
    const indentation = state.groupIndentation;

    if (indentation.length !== 0) {
        if (StringPrototypeIncludes(text, '\n')) {
            text = StringPrototypeReplace(text, /\n/g, `\n${indentation}`);
        }

        text = indentation + text;
    }

    const stream = useStdout ? state.stdout : state.stderr;

    if (stream === undefined) {
        print(text, !useStdout);

        return;
    }

    text += '\n';

    if (!state.ignoreErrors) {
        stream.write(text);

        return;
    }

    try {
        stream.write(text);
    } catch {
        // Like Node, a console created with ignoreErrors swallows write failures.
    }
}

function shouldColorize(stream: WritableLike | undefined) {
    if (stream === undefined) {
        // Native output follows the runtime's color decision for stdout.
        return consoleColorsEnabled();
    }

    if (!stream.isTTY) {
        return false;
    }

    return typeof stream.getColorDepth === 'function' ? stream.getColorDepth() > 2 : true;
}

function inspectOptionsFor(state: ConsoleState, stream: WritableLike | undefined) {
    let colors = state.colorMode === 'auto' ? shouldColorize(stream) : state.colorMode;
    const options =
        state.inspectOptions === undefined
            ? undefined
            : MapPrototypeGet(state.inspectOptions, stream);

    if (options !== undefined) {
        if (options.colors === undefined && colors !== undefined) {
            options.colors = colors;
        }

        return options;
    }

    return colors === undefined ? {} : { colors };
}

function formatFor(state: ConsoleState, useStdout: boolean, args: unknown[]): string {
    if (args.length === 1 && typeof args[0] === 'string') {
        return args[0];
    }

    const stream = useStdout ? state.stdout : state.stderr;

    ArrayPrototypeUnshift(args, inspectOptionsFor(state, stream));

    return ReflectApply(formatWithOptions, null, args);
}

function pad(value: number | string) {
    const text = `${value}`;

    return text.length < 2 ? `0${text}` : text;
}

// Follows formatTime() in Node's lib/internal/util/debuglog.js.
function formatTime(milliseconds: number): string {
    let hours = 0;
    let minutes = 0;
    let seconds = 0;

    if (milliseconds >= 1000) {
        if (milliseconds >= 60_000) {
            if (milliseconds >= 3_600_000) {
                hours = MathFloor(milliseconds / 3_600_000);
                milliseconds %= 3_600_000;
            }

            minutes = MathFloor(milliseconds / 60_000);
            milliseconds %= 60_000;
        }

        seconds = milliseconds / 1000;
    }

    if (hours !== 0 || minutes !== 0) {
        const parts = StringPrototypeSplit(NumberPrototypeToFixed(seconds, 3), '.', 2);
        const prefix = hours !== 0 ? `${hours}:${pad(minutes)}` : `${minutes}`;

        return `${prefix}:${pad(parts[0])}.${parts[1]} (${hours !== 0 ? 'h:m' : ''}m:ss.mmm)`;
    }

    if (seconds !== 0) {
        return `${NumberPrototypeToFixed(seconds, 3)}s`;
    }

    return `${+NumberPrototypeToFixed(milliseconds, 3)}ms`;
}

function logTime(console, state: ConsoleState, label: string, method: string, data?: unknown[]) {
    const start = MapPrototypeGet(state.times, label);

    if (start === undefined) {
        emitWarning(`No such label '${label}' for console.${method}()`);

        return false;
    }

    const args = ['%s: %s', label, formatTime(monotonicNow() - start)];

    if (data !== undefined) {
        for (let i = 0; i < data.length; i++) {
            ArrayPrototypePush(args, data[i]);
        }
    }

    ReflectApply(console.log, console, args);

    return true;
}

function collectionSize(getSize, value) {
    try {
        return getSize(value);
    } catch {
        return undefined;
    }
}

// Node inspects table cells with a depth of 0, except plain objects with more than two
// keys, which are summarized.
function cell(value) {
    const depth =
        value !== null &&
        typeof value === 'object' &&
        !ArrayIsArray(value) &&
        !ArrayBufferIsView(value) &&
        ObjectKeys(value).length > 2
            ? -1
            : 0;

    return StringPrototypeReplace(
        inspect(value, { depth, colors: false, breakLength: Infinity, maxArrayLength: 3 }),
        /\r?\n/g,
        '\\n',
    );
}

// Count terminal columns for common full-width characters and combining marks.
function displayWidth(text: string) {
    let width = 0;

    for (let i = 0; i < text.length; i++) {
        let code = StringPrototypeCharCodeAt(text, i);

        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const low = StringPrototypeCharCodeAt(text, i + 1);

            if (low >= 0xdc00 && low <= 0xdfff) {
                code = 0x10000 + (code - 0xd800) * 0x400 + low - 0xdc00;
                i++;
            }
        }

        if (
            (code >= 0x300 && code <= 0x36f) ||
            code === 0x200d ||
            (code >= 0xfe00 && code <= 0xfe0f)
        )
            continue;

        width +=
            (code >= 0x1100 && code <= 0x115f) ||
            (code >= 0x2e80 && code <= 0xa4cf) ||
            (code >= 0xac00 && code <= 0xd7a3) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0xff00 && code <= 0xff60) ||
            (code >= 0x1f300 && code <= 0x1faff) ||
            (code >= 0x20000 && code <= 0x3fffd)
                ? 2
                : 1;
    }

    return width;
}

function renderTable(headers: string[], rows: string[][]) {
    const widths = [];

    for (let i = 0; i < headers.length; i++) {
        let width = displayWidth(headers[i]);

        for (let j = 0; j < rows.length; j++) {
            width = MathMax(width, displayWidth(rows[j][i]));
        }

        widths[i] = width;
    }

    function border(left, middle, right) {
        const parts = [];

        for (let i = 0; i < widths.length; i++) {
            ArrayPrototypePush(parts, StringPrototypeRepeat('─', widths[i] + 2));
        }

        return left + ArrayPrototypeJoin(parts, middle) + right;
    }

    function line(values) {
        const parts = [];

        for (let i = 0; i < widths.length; i++) {
            ArrayPrototypePush(
                parts,
                ' ' +
                    values[i] +
                    StringPrototypeRepeat(' ', widths[i] - displayWidth(values[i]) + 1),
            );
        }

        return '│' + ArrayPrototypeJoin(parts, '│') + '│';
    }

    const lines = [border('┌', '┬', '┐'), line(headers), border('├', '┼', '┤')];

    for (let i = 0; i < rows.length; i++) {
        ArrayPrototypePush(lines, line(rows[i]));
    }

    ArrayPrototypePush(lines, border('└', '┴', '┘'));

    return ArrayPrototypeJoin(lines, '\n');
}

function tableText(data, properties) {
    const mapSize = collectionSize(MapPrototypeGetSize, data);
    const setSize = collectionSize(SetPrototypeGetSize, data);
    const rows: string[][] = [];

    if (mapSize !== undefined) {
        const iterator = MapPrototypeEntries(data);

        for (let i = 0; ; i++) {
            const next = MapIteratorPrototypeNext(iterator);

            if (next.done) break;
            ArrayPrototypePush(rows, [StringCtor(i), cell(next.value[0]), cell(next.value[1])]);
        }

        return renderTable(['(iteration index)', 'Key', 'Values'], rows);
    }

    if (setSize !== undefined) {
        const iterator = SetPrototypeValues(data);

        for (let i = 0; ; i++) {
            const next = SetIteratorPrototypeNext(iterator);

            if (next.done) break;
            ArrayPrototypePush(rows, [StringCtor(i), cell(next.value)]);
        }

        return renderTable(['(iteration index)', 'Values'], rows);
    }

    const keys = ObjectKeys(data);
    const columns: string[] = [];
    let primitive = false;

    if (properties !== undefined) {
        for (let i = 0; i < properties.length; i++) {
            const key = StringCtor(properties[i]);

            if (!ArrayPrototypeIncludes(columns, key)) ArrayPrototypePush(columns, key);
        }
    } else {
        for (let i = 0; i < keys.length; i++) {
            const value = data[keys[i]];

            if (value === null || typeof value !== 'object') {
                primitive = true;
                continue;
            }

            const names = ObjectKeys(value);

            for (let j = 0; j < names.length; j++) {
                if (!ArrayPrototypeIncludes(columns, names[j])) {
                    ArrayPrototypePush(columns, names[j]);
                }
            }
        }
    }

    for (let i = 0; i < keys.length; i++) {
        const value = data[keys[i]];
        const object = value !== null && typeof value === 'object';
        const row = [keys[i]];

        for (let j = 0; j < columns.length; j++) {
            const key = columns[j];

            ArrayPrototypePush(
                row,
                object && ObjectPrototypeHasOwnProperty(value, key) ? cell(value[key]) : '',
            );
        }

        if (primitive) ArrayPrototypePush(row, object ? '' : cell(value));
        ArrayPrototypePush(rows, row);
    }

    const headers = ['(index)'];

    for (let i = 0; i < columns.length; i++) ArrayPrototypePush(headers, columns[i]);
    if (primitive) ArrayPrototypePush(headers, 'Values');

    return renderTable(headers, rows);
}

const consoleMethods = {
    log(...args) {
        const state = stateOf(this);

        writeToConsole(state, true, formatFor(state, true, args));
    },

    info(...args) {
        const state = stateOf(this);

        writeToConsole(state, true, formatFor(state, true, args));
    },

    debug(...args) {
        const state = stateOf(this);

        writeToConsole(state, true, formatFor(state, true, args));
    },

    warn(...args) {
        const state = stateOf(this);

        writeToConsole(state, false, formatFor(state, false, args));
    },

    error(...args) {
        const state = stateOf(this);

        writeToConsole(state, false, formatFor(state, false, args));
    },

    dir(object, options) {
        const state = stateOf(this);

        writeToConsole(
            state,
            true,
            inspect(object, {
                customInspect: false,
                ...inspectOptionsFor(state, state.stdout),
                ...options,
            }),
        );
    },

    time(label: unknown = 'default') {
        const state = stateOf(this);
        const key = `${label}`;

        if (MapPrototypeHas(state.times, key)) {
            emitWarning(`Label '${key}' already exists for console.time()`);

            return;
        }

        MapPrototypeSet(state.times, key, monotonicNow());
    },

    timeEnd(label: unknown = 'default') {
        const state = stateOf(this);
        const key = `${label}`;

        if (logTime(this, state, key, 'timeEnd')) {
            MapPrototypeDelete(state.times, key);
        }
    },

    timeLog(label: unknown = 'default', ...data) {
        logTime(this, stateOf(this), `${label}`, 'timeLog', data);
    },

    trace: function trace(...args) {
        const state = stateOf(this);
        const error = {
            name: 'Trace',
            message: formatFor(state, false, args),
            stack: undefined as unknown,
        };

        captureStackTrace(error, trace);

        // Tuki stacks do not repeat the `name: message` heading that V8 adds.
        this.error(
            `Trace: ${error.message}\n${StringPrototypeReplace(`${error.stack}`, /\n$/, '')}`,
        );
    },

    assert(expression, ...args) {
        if (expression) {
            return;
        }

        if (args.length !== 0 && typeof args[0] === 'string') {
            args[0] = `Assertion failed: ${args[0]}`;
        } else {
            ArrayPrototypeUnshift(args, 'Assertion failed');
        }

        ReflectApply(this.warn, this, args);
    },

    // Without a terminal stream there is nothing to clear, as in Node for non-TTY output.
    clear() {
        stateOf(this);
    },

    count(label: unknown = 'default') {
        const state = stateOf(this);
        const key = `${label}`;
        const count = (MapPrototypeGet(state.counts, key) ?? 0) + 1;

        MapPrototypeSet(state.counts, key, count);
        this.log(`${key}: ${count}`);
    },

    countReset(label: unknown = 'default') {
        const state = stateOf(this);
        const key = `${label}`;

        if (!MapPrototypeHas(state.counts, key)) {
            emitWarning(`Count for '${key}' does not exist`);

            return;
        }

        MapPrototypeDelete(state.counts, key);
    },

    group(...data) {
        if (data.length > 0) {
            ReflectApply(this.log, this, data);
        }

        const state = stateOf(this);

        state.groupIndentation += StringPrototypeRepeat(' ', state.groupIndentationWidth);
    },

    groupEnd() {
        const state = stateOf(this);
        const indentation = state.groupIndentation;

        state.groupIndentation = StringPrototypeSlice(
            indentation,
            0,
            indentation.length - state.groupIndentationWidth,
        );
    },

    table(data, properties?) {
        if (properties !== undefined && !ArrayIsArray(properties)) {
            throw invalidArgType('properties', 'an instance of Array', properties);
        }

        if (data === null || typeof data !== 'object') {
            return this.log(data);
        }

        this.log(tableText(data, properties));
    },
};

function createState(
    stdout: WritableLike | undefined,
    stderr: WritableLike | undefined,
    ignoreErrors: unknown,
    colorMode: 'auto' | boolean,
    inspectOptions: ConsoleState['inspectOptions'],
    groupIndentation = 2,
): ConsoleState {
    return {
        stdout,
        stderr,
        ignoreErrors: !!ignoreErrors,
        colorMode,
        inspectOptions,
        groupIndentationWidth: groupIndentation,
        groupIndentation: '',
        times: new MapCtor(),
        counts: new MapCtor(),
    };
}

function writableStreamError(name: string) {
    return codedError(
        TypeErrorCtor,
        'ERR_CONSOLE_WRITABLE_STREAM',
        `Console expects a writable stream instance for ${name}`,
    );
}

function isMap(value: unknown): value is Map<unknown, Record<string, unknown>> {
    try {
        MapPrototypeGetSize(value);

        return true;
    } catch {
        return false;
    }
}

function Console(options /* or: stdout, stderr, ignoreErrors = true */) {
    if (new.target === undefined) {
        return ReflectConstruct(Console, arguments);
    }

    if (!options || typeof options.write === 'function') {
        options = {
            stdout: options,
            stderr: arguments[1],
            ignoreErrors: arguments[2],
        };
    }

    const {
        stdout,
        stderr = stdout,
        ignoreErrors = true,
        colorMode = 'auto',
        inspectOptions,
        groupIndentation,
    } = options;

    if (!stdout || typeof stdout.write !== 'function') {
        throw writableStreamError('stdout');
    }

    if (!stderr || typeof stderr.write !== 'function') {
        throw writableStreamError('stderr');
    }

    if (colorMode !== 'auto' && colorMode !== true && colorMode !== false) {
        throw invalidArgValue('colorMode', colorMode, "must be one of: 'auto', true, false");
    }

    if (groupIndentation !== undefined) {
        validateInteger(groupIndentation, 'groupIndentation', 0, kMaxGroupIndentation);
    }

    let inspectOptionsMap: ConsoleState['inspectOptions'];

    if (inspectOptions !== undefined) {
        if (inspectOptions === null || typeof inspectOptions !== 'object') {
            throw invalidArgType('options.inspectOptions', 'of type object', inspectOptions);
        }

        if (isMap(inspectOptions)) {
            inspectOptionsMap = inspectOptions;
        } else {
            inspectOptionsMap = new MapCtor();
            MapPrototypeSet(inspectOptionsMap, stdout, inspectOptions);
            MapPrototypeSet(inspectOptionsMap, stderr, inspectOptions);
        }

        const entries = MapPrototypeEntries(inspectOptionsMap);

        for (;;) {
            const next = MapIteratorPrototypeNext(entries);

            if (next.done) {
                break;
            }

            if (next.value[1].colors !== undefined && options.colorMode !== undefined) {
                throw codedError(
                    TypeErrorCtor,
                    'ERR_INCOMPATIBLE_OPTION_PAIR',
                    'Option "options.inspectOptions.color" cannot be used in combination ' +
                        'with option "colorMode"',
                );
            }
        }
    }

    WeakMapPrototypeSet(
        states,
        this,
        createState(stdout, stderr, ignoreErrors, colorMode, inspectOptionsMap, groupIndentation),
    );

    // Bind the methods found through the instance, so subclasses can override them.
    const keys = ObjectKeys(Console.prototype);

    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];

        this[key] = FunctionPrototypeBind(this[key], this);
        ObjectDefineProperty(this[key], 'name', { value: key });
    }

    ObjectDefineProperty(this, SymbolToStringTag, {
        value: 'console',
        writable: false,
        enumerable: false,
        configurable: true,
    });
}

ObjectDefineProperty(Console, SymbolHasInstance, {
    value: function (instance: unknown) {
        return (
            instance !== null &&
            (typeof instance === 'object' || typeof instance === 'function') &&
            WeakMapPrototypeHas(states, instance)
        );
    },
});

{
    const names = ReflectOwnKeys(consoleMethods);

    for (let i = 0; i < names.length; i++) {
        const name = names[i];

        Console.prototype[name] = consoleMethods[name];
    }

    Console.prototype.dirxml = Console.prototype.log;
    Console.prototype.groupCollapsed = Console.prototype.group;
}

const console = { __proto__: {} } as Record<string, any>;

{
    const names = ReflectOwnKeys(Console.prototype);

    for (let i = 0; i < names.length; i++) {
        const name = names[i];

        if (name === 'constructor') {
            continue;
        }

        const descriptor = ReflectGetOwnPropertyDescriptor(Console.prototype, name);
        const method = descriptor.value;

        descriptor.value = FunctionPrototypeBind(method, console);
        ObjectDefineProperty(descriptor.value, 'name', { value: name });
        ObjectDefineProperty(console, name, descriptor);
    }

    WeakMapPrototypeSet(
        states,
        console,
        createState(undefined, undefined, true, 'auto', undefined),
    );
    ObjectDefineProperty(console, SymbolToStringTag, {
        value: 'console',
        writable: false,
        enumerable: false,
        configurable: true,
    });
    console.Console = Console;
}

export const {
    log,
    info,
    debug,
    warn,
    error,
    dir,
    time,
    timeEnd,
    timeLog,
    trace,
    assert,
    clear,
    count,
    countReset,
    group,
    groupEnd,
    table,
    dirxml,
    groupCollapsed,
} = console;

export { Console, console };
export default console;
