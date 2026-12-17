import { primordials } from 'tuki:core/primordials';
import { nativeBytes } from 'tuki:encoding/bytes';
import {
    codedError,
    invalidArgType,
    validateBoolean,
    validateInteger,
    validateObject,
    validateString,
} from 'tuki:node/errors';
import {
    sqliteCreate,
    sqliteOpen,
    sqliteClose,
    sqliteIsOpen,
    sqliteIsTransaction,
    sqliteExec,
    sqliteLocation,
    sqliteEnableExtension,
    sqliteLoadExtension,
    sqliteDefensive,
    sqlitePrepare,
    sqliteStatementClose,
    sqliteStatementSql,
    sqliteColumns,
    sqliteExecute,
    sqliteIterate,
    sqliteNext,
    sqliteIteratorClose,
} from 'tuki:node-sqlite/ops';

const {
    Error,
    TypeError,
    ArrayBufferIsView,
    ArrayIsArray,
    ObjectFreeze,
    ObjectGetOwnPropertyNames,
    ObjectCreate,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    SymbolDispose,
} = primordials;
const SymbolIterator: typeof Symbol.iterator = primordials.SymbolIterator;

export type SQLInputValue =
    | null
    | undefined
    | number
    | bigint
    | string
    | boolean
    | ArrayBuffer
    | ArrayBufferView;
export type SQLOutputValue = null | number | bigint | string | Uint8Array;
export type Row = Record<string, SQLOutputValue> | SQLOutputValue[];
export interface SQLQuery {
    readonly text: string;
    readonly values: readonly SQLInputValue[];
}
const queries = new WeakMap<object, SQLQuery>();

function invalid(message: string): never {
    throw codedError(Error, 'ERR_INVALID_STATE', message);
}

function binding(value: unknown): SQLInputValue {
    if (
        value === null ||
        value === undefined ||
        typeof value === 'number' ||
        typeof value === 'bigint' ||
        typeof value === 'string' ||
        typeof value === 'boolean'
    ) {
        return value as SQLInputValue;
    }
    if (typeof value === 'object') {
        try {
            return nativeBytes(value);
        } catch {
            // Report a SQLite binding error, not an implementation-specific byte conversion error.
        }
    }
    throw invalidArgType('value', 'a SQLite-compatible value', value);
}

/** Tuki extension. Interpolations are SQLite parameters, never SQL fragments. */
export function sql(strings: TemplateStringsArray, ...values: SQLInputValue[]): SQLQuery {
    if (
        !ArrayIsArray(strings) ||
        strings.length !== values.length + 1 ||
        !ArrayIsArray(strings.raw)
    ) {
        throw invalidArgType('strings', 'a template strings array', strings);
    }
    let text = '';
    const parameters: SQLInputValue[] = [];
    for (let i = 0; i < strings.length; i++) {
        validateString(strings[i], 'template segment');
        text += strings[i];
        if (i < values.length) {
            text += '?';
            parameters[i] = binding(values[i]);
        }
    }
    const query = ObjectFreeze({ text, values: ObjectFreeze(parameters) });
    WeakMapPrototypeSet(queries, query, query);
    return query;
}

function queryOf(value: unknown): SQLQuery | undefined {
    return value !== null && typeof value === 'object'
        ? WeakMapPrototypeGet(queries, value)
        : undefined;
}

function sourceOf(value: string | SQLQuery): [string, SQLQuery | undefined] {
    const query = queryOf(value);
    if (query !== undefined) return [query.text, query];
    validateString(value, 'sql');
    return [value, undefined];
}

interface DatabaseOptions {
    open?: boolean;
    readOnly?: boolean;
    wal?: boolean;
    enableForeignKeyConstraints?: boolean;
    enableDoubleQuotedStringLiterals?: boolean;
    allowExtension?: boolean;
    timeout?: number;
    readBigInts?: boolean;
    returnArrays?: boolean;
    allowBareNamedParameters?: boolean;
    allowUnknownNamedParameters?: boolean;
}

function booleanOption(
    options: DatabaseOptions,
    key: keyof DatabaseOptions,
    fallback: boolean,
): boolean {
    const value = options[key];
    if (value === undefined) return fallback;
    validateBoolean(value, 'options.' + key);
    return value;
}

const statementToken = ObjectCreate(null);
export class DatabaseSync {
    #handle: unknown;
    #readBigInts: boolean;
    #returnArrays: boolean;
    #allowBareNamedParameters: boolean;
    #allowUnknownNamedParameters: boolean;

    constructor(location: string, options: DatabaseOptions = {}) {
        validateString(location, 'location');
        validateObject(options, 'options');
        const open = booleanOption(options, 'open', true);
        const readOnly = booleanOption(options, 'readOnly', false);
        const wal = booleanOption(options, 'wal', false);
        const foreignKeys = booleanOption(options, 'enableForeignKeyConstraints', true);
        const doubleQuoted = booleanOption(options, 'enableDoubleQuotedStringLiterals', false);
        const allowExtension = booleanOption(options, 'allowExtension', false);
        const timeout = options.timeout === undefined ? 0 : options.timeout;
        validateInteger(timeout, 'options.timeout', 0, 2147483647);
        this.#readBigInts = booleanOption(options, 'readBigInts', false);
        this.#returnArrays = booleanOption(options, 'returnArrays', false);
        this.#allowBareNamedParameters = booleanOption(options, 'allowBareNamedParameters', true);
        this.#allowUnknownNamedParameters = booleanOption(
            options,
            'allowUnknownNamedParameters',
            false,
        );
        this.#handle = sqliteCreate(
            location,
            open,
            readOnly,
            foreignKeys,
            doubleQuoted,
            timeout,
            allowExtension,
            wal,
        );
    }
    get isOpen(): boolean {
        return sqliteIsOpen(this.#handle);
    }
    get isTransaction(): boolean {
        return sqliteIsTransaction(this.#handle);
    }
    open(): void {
        sqliteOpen(this.#handle);
    }
    close(): void {
        sqliteClose(this.#handle);
    }
    [SymbolDispose](): void {
        if (this.isOpen) this.close();
    }
    exec(source: string | SQLQuery): void {
        const compiled = sourceOf(source);
        const text = compiled[0];
        const query = compiled[1];
        if (query === undefined) {
            sqliteExec(this.#handle, text);
            return;
        }
        const statement = this.prepare(query);
        try {
            statement.run();
        } finally {
            statement.close();
        }
    }
    prepare(source: string | SQLQuery): StatementSync {
        const statement = sourceOf(source);
        const text = statement[0];
        const query = statement[1];
        return new StatementSync(
            statementToken,
            sqlitePrepare(this.#handle, text, query !== undefined),
            query,
            this.#readBigInts,
            this.#returnArrays,
            this.#allowBareNamedParameters,
            this.#allowUnknownNamedParameters,
        );
    }
    location(dbName = 'main'): string | null {
        validateString(dbName, 'dbName');
        return sqliteLocation(this.#handle, dbName);
    }
    enableLoadExtension(allow: boolean): void {
        validateBoolean(allow, 'allow');
        sqliteEnableExtension(this.#handle, allow);
    }
    loadExtension(path: string): void {
        validateString(path, 'path');
        sqliteLoadExtension(this.#handle, path);
    }
    enableDefensive(active: boolean): void {
        validateBoolean(active, 'active');
        sqliteDefensive(this.#handle, active);
    }
}

type NamedParameters = Record<string, SQLInputValue>;
type Parameters = (SQLInputValue | NamedParameters)[];
type Bindings = [string[], SQLInputValue[], SQLInputValue[]];
function parameters(args: Parameters): Bindings {
    const names: string[] = [];
    const named: SQLInputValue[] = [];
    const positional: SQLInputValue[] = [];
    let start = 0;
    const first = args[0];
    if (first !== null && typeof first === 'object' && !ArrayBufferIsView(first)) {
        // ArrayBuffers are scalar BLOBs, other objects supply named bindings.
        let isBuffer = false;
        try {
            nativeBytes(first);
            isBuffer = true;
        } catch {}
        if (!isBuffer) {
            const keys = ObjectGetOwnPropertyNames(first);
            for (let i = 0; i < keys.length; i++) {
                names[i] = keys[i];
                named[i] = binding((first as NamedParameters)[keys[i]]);
            }
            start = 1;
        }
    }
    for (let i = start; i < args.length; i++) {
        positional[i - start] = binding(args[i]);
    }
    return [names, named, positional];
}

export interface StatementColumn {
    name: string;
    column: string | null;
    table: string | null;
    database: string | null;
    type: string | null;
}
export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
}

export class StatementSync {
    #handle: unknown;
    #query: SQLQuery | undefined;
    #bigints: boolean;
    #arrays: boolean;
    #bare: boolean;
    #unknown: boolean;
    #closed = false;

    constructor(
        token: unknown,
        handle: unknown,
        query: SQLQuery | undefined,
        bigints: boolean,
        arrays: boolean,
        bare: boolean,
        unknown: boolean,
    ) {
        if (token !== statementToken) {
            throw codedError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
        }
        this.#handle = handle;
        this.#query = query;
        this.#bigints = bigints;
        this.#arrays = arrays;
        this.#bare = bare;
        this.#unknown = unknown;
    }
    #check(): void {
        if (this.#closed) invalid('statement has been finalized');
    }
    #bindings(args: Parameters): Bindings {
        this.#check();
        if (this.#query !== undefined) {
            if (args.length !== 0) invalid('sql template parameters are already bound');
            const values: SQLInputValue[] = [];
            for (let i = 0; i < this.#query.values.length; i++) {
                values[i] = binding(this.#query.values[i]);
            }
            return [[], [], values];
        }
        return parameters(args);
    }
    #execute(args: Parameters, mode: number): unknown {
        const bound = this.#bindings(args);
        const names = bound[0];
        const named = bound[1];
        const positional = bound[2];
        return sqliteExecute(
            this.#handle,
            names,
            named,
            positional,
            this.#bare,
            this.#unknown,
            this.#query !== undefined,
            this.#bigints,
            this.#arrays,
            mode,
        );
    }
    all(...args: Parameters): Row[] {
        return this.#execute(args, 0) as Row[];
    }
    get(...args: Parameters): Row | undefined {
        return this.#execute(args, 1) as Row | undefined;
    }
    run(...args: Parameters): StatementResultingChanges {
        return this.#execute(args, 2) as StatementResultingChanges;
    }
    iterate(...args: Parameters): IterableIterator<Row> {
        const bound = this.#bindings(args);
        const names = bound[0];
        const named = bound[1];
        const positional = bound[2];
        const cursor = sqliteIterate(
            this.#handle,
            names,
            named,
            positional,
            this.#bare,
            this.#unknown,
            this.#query !== undefined,
            this.#bigints,
            this.#arrays,
        );
        let done = false;
        return {
            next(): IteratorResult<Row> {
                if (done) return { done: true, value: undefined };
                try {
                    const value = sqliteNext(cursor);
                    if (value !== undefined) return { done: false, value: value as Row };
                    done = true;
                    return { done: true, value: undefined };
                } catch (error) {
                    done = true;
                    sqliteIteratorClose(cursor);
                    throw error;
                }
            },
            return(): IteratorResult<Row> {
                if (!done) {
                    done = true;
                    sqliteIteratorClose(cursor);
                }
                return { done: true, value: undefined };
            },
            [SymbolIterator]() {
                return this;
            },
        };
    }
    get sourceSQL(): string {
        this.#check();
        return sqliteStatementSql(this.#handle, false);
    }
    get expandedSQL(): string {
        this.#check();
        return sqliteStatementSql(this.#handle, true);
    }
    columns(): StatementColumn[] {
        this.#check();
        return sqliteColumns(this.#handle) as StatementColumn[];
    }
    setReadBigInts(enabled: boolean): void {
        this.#check();
        validateBoolean(enabled, 'enabled');
        this.#bigints = enabled;
    }
    setReturnArrays(enabled: boolean): void {
        this.#check();
        validateBoolean(enabled, 'enabled');
        this.#arrays = enabled;
    }
    setAllowBareNamedParameters(enabled: boolean): void {
        this.#check();
        validateBoolean(enabled, 'enabled');
        this.#bare = enabled;
    }
    setAllowUnknownNamedParameters(enabled: boolean): void {
        this.#check();
        validateBoolean(enabled, 'enabled');
        this.#unknown = enabled;
    }
    close(): void {
        if (this.#closed) return;
        sqliteStatementClose(this.#handle);
        this.#closed = true;
    }
    [SymbolDispose](): void {
        this.close();
    }
}

export const constants = ObjectFreeze({
    SQLITE_CHANGESET_OMIT: 0,
    SQLITE_CHANGESET_REPLACE: 1,
    SQLITE_CHANGESET_ABORT: 2,
    SQLITE_CHANGESET_DATA: 1,
    SQLITE_CHANGESET_NOTFOUND: 2,
    SQLITE_CHANGESET_CONFLICT: 3,
    SQLITE_CHANGESET_CONSTRAINT: 4,
    SQLITE_CHANGESET_FOREIGN_KEY: 5,
    SQLITE_OK: 0,
    SQLITE_DENY: 1,
    SQLITE_IGNORE: 2,
});

export default { DatabaseSync, StatementSync, constants, sql };
