declare module 'tuki:streams/ops' {
    export function streamMarkUncloneable(object: object): void;
    /** StructuredClone of a chunk for the second branch of a teed stream. */
    export function cloneChunk<T>(chunk: T): T;

    /** A chunk, null at the end, or a promise that settles when reading will not block. */
    export function nativeSourceRead(
        handle: unknown,
        max: number,
    ): Uint8Array | null | Promise<undefined>;

    /** Bytes written into `view`, null at the end, or a readiness promise. */
    export function nativeSourceReadInto(
        handle: unknown,
        view: Uint8Array,
    ): number | null | Promise<undefined>;

    export function nativeSourceCancel(handle: unknown): void;

    /** Undefined when the write completed, or a promise for its completion. */
    export function nativeSinkWrite(
        handle: unknown,
        chunk: Uint8Array,
    ): Promise<undefined> | undefined;
    export function nativeSinkClose(handle: unknown): Promise<undefined> | undefined;
    export function nativeSinkAbort(handle: unknown): void;

    export function nativePipeControl(): unknown;
    export function nativePipeStop(control: unknown): void;

    /** Settles with `[kind, message]`, where kind is done, source, sink, or stopped. */
    export function nativePipe(
        source: unknown,
        sink: unknown,
        control: unknown,
    ): Promise<[string, string | null]>;
}
