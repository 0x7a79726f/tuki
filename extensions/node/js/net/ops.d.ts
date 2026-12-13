declare module 'tuki:node-net/ops' {
    export function netIp(value: string): 0 | 4 | 6;
    export function netError(
        raw: number,
        kind: string,
        syscall: string,
    ): { errno: number; code: string; message: string; syscall: string };
}
