declare module 'tuki:streams/ops' {
    /** StructuredClone of a chunk for the second branch of a teed stream. */
    export function cloneChunk<T>(chunk: T): T;
}
