declare module 'tuki:node-stream/ops' {
    export function stdioIsTerminal(fd: number): boolean;
    export function stdioWrite(
        fd: number,
        chunk: Uint8Array,
        blocking: boolean,
    ): [unknown, Promise<void | import('tuki:node/errors').ErrorContext>] | undefined;
    export function stdioRead(
        fd: number,
        size: number,
        referenced: boolean,
    ): [unknown, Promise<Uint8Array | undefined>];
    export function stdioRef(handle: unknown, referenced: boolean): void;
    export function stdioCancel(handle: unknown): void;
    export function ttyIsatty(fd: number): boolean;
    export function ttySize(fd: number): [number, number];
    export function ttyRawMode(fd: number, enabled: boolean): void;
    export function ttyWatchSize(
        fd: number,
        columns: number,
        rows: number,
    ): [unknown, Promise<[number, number] | undefined>];
}
