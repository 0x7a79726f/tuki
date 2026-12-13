declare module 'tuki:node-dgram/ops' {
    export function dgramError(
        raw: number,
        kind: string,
        syscall: string,
    ): {
        code: string;
        errno: number;
        message: string;
        syscall: string;
    };
}
