declare module 'tuki:node-stream/ops' {
    export function replPrepare(
        source: string,
        importHelper: string,
    ): [source: string, asynchronous: boolean, incomplete: boolean];

    export function replImport(
        base: string,
        specifier: string,
        keys: string[],
        kind: string | undefined,
    ): [evaluation: Promise<unknown>, namespace: object];
}
