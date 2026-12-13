declare module 'tuki:node-stream/ops' {
    export function stdioIsTerminal(fd: number): boolean;
    export function stdioWrite(fd: number, chunk: Uint8Array): void;
    export function stdioRead(
        fd: number,
        size: number,
        referenced: boolean,
    ): [unknown, Promise<Uint8Array | undefined>];
    export function stdioReadRef(handle: unknown, referenced: boolean): void;
    export function stdioReadCancel(handle: unknown): void;
    export function ttyIsatty(fd: number): boolean;
    export function ttySize(fd: number): [number, number];
    export function ttyRawMode(fd: number, enabled: boolean): void;
    export function ttyWatchSize(
        fd: number,
        columns: number,
        rows: number,
    ): [unknown, Promise<[number, number] | undefined>];
}
