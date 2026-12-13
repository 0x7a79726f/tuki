declare module 'tuki:node-sqlite/ops' {
    export function sqliteCreate(
        path: string,
        open: boolean,
        readOnly: boolean,
        foreignKeys: boolean,
        doubleQuoted: boolean,
        timeout: number,
        allowExtension: boolean,
        wal: boolean,
    ): unknown;
    export function sqliteOpen(db: unknown): void;
    export function sqliteClose(db: unknown): void;
    export function sqliteIsOpen(db: unknown): boolean;
    export function sqliteIsTransaction(db: unknown): boolean;
    export function sqliteExec(db: unknown, source: string): void;
    export function sqliteLocation(db: unknown, name: string): string | null;
    export function sqliteEnableExtension(db: unknown, enabled: boolean): void;
    export function sqliteLoadExtension(db: unknown, path: string): void;
    export function sqliteDefensive(db: unknown, enabled: boolean): void;
    export function sqlitePrepare(db: unknown, source: string, tagged: boolean): unknown;
    export function sqliteStatementClose(statement: unknown): void;
    export function sqliteStatementSql(statement: unknown, expanded: boolean): string;
    export function sqliteColumns(statement: unknown): unknown[];
    export function sqliteExecute(
        statement: unknown,
        names: string[],
        named: unknown[],
        positional: unknown[],
        bare: boolean,
        unknown: boolean,
        tagged: boolean,
        bigints: boolean,
        arrays: boolean,
        mode: number,
    ): unknown;
    export function sqliteIterate(
        statement: unknown,
        names: string[],
        named: unknown[],
        positional: unknown[],
        bare: boolean,
        unknown: boolean,
        tagged: boolean,
        bigints: boolean,
        arrays: boolean,
    ): unknown;
    export function sqliteNext(cursor: unknown): unknown;
    export function sqliteIteratorClose(cursor: unknown): void;
}
