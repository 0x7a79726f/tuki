declare module 'tuki:node-zlib/ops' {
    export function zlibCreate(
        mode: number,
        level: number,
        window: number,
        rejectGarbage: boolean,
        params: number[],
    ): unknown;
    export function zlibProcess(
        handle: unknown,
        input: Uint8Array,
        flush: number,
        limit: number,
    ): Promise<Uint8Array>;
    export function zlibSync(
        mode: number,
        input: Uint8Array,
        level: number,
        window: number,
        rejectGarbage: boolean,
        params: number[],
        flush: number,
        limit: number,
    ): Uint8Array;
    export function zlibAsync(
        mode: number,
        input: Uint8Array,
        level: number,
        window: number,
        rejectGarbage: boolean,
        params: number[],
        flush: number,
        limit: number,
    ): Promise<Uint8Array>;
    export function nativeCrc32(input: Uint8Array, value: number): number;
}
