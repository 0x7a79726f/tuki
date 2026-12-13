declare module 'tuki:node-stream/ops' {
    export function stdioIsTerminal(fd: number): boolean;
    export function stdioWrite(fd: number, chunk: Uint8Array): void;
    export function stdioRead(
        size: number,
        referenced: boolean,
    ): [unknown, Promise<Uint8Array | undefined>];
    export function stdioReadRef(handle: unknown, referenced: boolean): void;
    export function stdioReadCancel(handle: unknown): void;
}
