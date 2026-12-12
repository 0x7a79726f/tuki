declare module 'tuki:fs/ops' {
    export function readFileSync(path: string): Uint8Array;
    export function writeFileSync(path: string, bytes: Uint8Array): void;
    export function readFileAsync(path: string): Promise<Uint8Array>;
    export function writeFileAsync(path: string, bytes: Uint8Array): Promise<void>;
    export function pathSync(
        operation: string,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): string;
    export function pathAsync(
        operation: string,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): Promise<string>;
    export function appendSync(
        path: string,
        bytes: Uint8Array,
        flag: string,
        mode: number,
    ): string;
    export function appendAsync(
        path: string,
        bytes: Uint8Array,
        flag: string,
        mode: number,
    ): Promise<string>;
}
