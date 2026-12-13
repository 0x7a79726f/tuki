declare module 'tuki:console/ops' {
    export function readLine(message: string): string | undefined;
    export function print(value: string, error: boolean): void;
    export function monotonicNow(): number;
}
