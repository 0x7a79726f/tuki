declare module 'tuki:node/ops' {
    export function vmCreateContext(): [unknown, object];
    export function vmValidateScript(
        source: string,
        filename: string,
        line: number,
        column: number,
    ): void;
    export function vmRunScript(
        handle: unknown,
        source: string,
        filename: string,
        line: number,
        column: number,
    ): unknown;
    export function vmCompileFunction(
        handle: unknown,
        source: string,
        params: string[],
        filename: string,
        line: number,
        column: number,
    ): Function;
}
