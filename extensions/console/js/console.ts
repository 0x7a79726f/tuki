import { inspect } from 'node:util';
import { invalidArgType } from 'tuki:node/errors';
import { primordials } from 'tuki:core/primordials';
import { print } from 'tuki:console/ops';

function formatArgs(args) {
    let message = '';

    for (let i = 0; i < args.length; i++) {
        if (i !== 0) {
            message += ' ';
        }

        const arg = args[i];

        message += typeof arg === 'string' ? arg : inspect(arg);
    }

    return message;
}

function writeFunction(streamOrWriter) {
    if (typeof streamOrWriter === 'function') {
        return streamOrWriter;
    }

    if (streamOrWriter && typeof streamOrWriter.write === 'function') {
        return (data) => streamOrWriter.write(data);
    }

    return undefined;
}

const {
    Map: MapCtor,
    Error: ErrorCtor,
    String: StringCtor,
    MapPrototypeHas,
    MapPrototypeSet,
    MapPrototypeGet,
    MapPrototypeDelete,
    DateNow,
    ArrayIsArray,
    ArrayPrototypePush,
    ArrayPrototypeJoin,
    ArrayPrototypeIncludes,
    ObjectKeys,
    ObjectPrototypeHasOwnProperty,
    MapPrototypeGetSize,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    SetPrototypeGetSize,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
    StringPrototypeRepeat,
    StringPrototypeReplace,
    MathMax,
} = primordials;

function collectionSize(getSize, value) {
    try {
        return getSize(value);
    } catch {
        return undefined;
    }
}

function cell(value) {
    return StringPrototypeReplace(
        inspect(value, { depth: 0, colors: false, breakLength: Infinity }),
        /\r?\n/g,
        '\\n',
    );
}

function renderTable(headers: string[], rows: string[][]) {
    const widths = [];

    for (let i = 0; i < headers.length; i++) {
        let width = headers[i].length;

        for (let j = 0; j < rows.length; j++) {
            width = MathMax(width, rows[j][i].length);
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
                ' ' + values[i] + StringPrototypeRepeat(' ', widths[i] - values[i].length + 1),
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
    if (properties !== undefined && !ArrayIsArray(properties)) {
        throw invalidArgType('properties', 'an instance of Array', properties);
    }

    if (data === null || typeof data !== 'object') {
        return formatArgs([data]);
    }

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

class Console {
    #stdout;
    #stderr;
    #timers = new MapCtor();

    constructor(stdout?: unknown, stderr?: unknown) {
        this.#stdout = (stdout && writeFunction(stdout)) || ((value) => print(value, false));

        this.#stderr = (stderr && writeFunction(stderr)) || ((value) => print(value, true));
    }

    log(...args) {
        this.#stdout(formatArgs(args), false);
    }

    error(...args) {
        this.#stderr(formatArgs(args), true);
    }

    debug(...args) {
        this.#stdout(formatArgs(args), false);
    }

    info(...args) {
        this.#stdout(formatArgs(args), false);
    }

    warn(...args) {
        this.#stderr(formatArgs(args), true);
    }

    table(data, properties?) {
        this.#stdout(tableText(data, properties), false);
    }

    dir(value, options) {
        this.#stdout(inspect(value, options), false);
    }

    dirxml(value, options) {
        this.#stdout(inspect(value, options), false);
    }

    trace(...args) {
        const stack = new ErrorCtor().stack;

        this.#stderr(`${formatArgs(args)}\n${stack}`, true);
    }

    assert(condition, ...args) {
        if (!condition) {
            const message = args.length > 0 ? formatArgs(args) : 'Assertion failed';

            this.#stderr(message, true);
        }
    }

    time(label = 'default') {
        label = StringCtor(label);

        if (MapPrototypeHas(this.#timers, label)) {
            this.#stderr(`Timer already exists: ${label}`, true);

            return;
        }

        MapPrototypeSet(this.#timers, label, DateNow());
    }

    timeEnd(label = 'default') {
        label = StringCtor(label);

        if (!MapPrototypeHas(this.#timers, label)) {
            this.#stderr(`No such label: ${label}`, true);

            return;
        }

        const duration = DateNow() - MapPrototypeGet(this.#timers, label);

        MapPrototypeDelete(this.#timers, label);

        this.#stdout(`${label}: ${duration}ms`, false);
    }
}

const console = new Console() as Console & { Console: typeof Console };

console.Console = Console;

export const table = (data, properties?) => console.table(data, properties);
export { console, Console };
export default console;
