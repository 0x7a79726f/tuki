declare module 'tuki:structured-clone/ops' {
    /** Clone `value`, transferring and detaching the buffers in `transfer`. */
    export function structuredClone(value: unknown, transfer?: readonly object[]): unknown;
}
