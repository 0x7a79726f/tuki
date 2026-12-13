declare module 'tuki:fs/ops' {
    export function readFileSync(path: string, flags: number): Uint8Array;
    export function readFileAsync(path: string, flags: number): Promise<Uint8Array>;
    export function writeFileSync(
        path: string,
        bytes: Uint8Array,
        flags: number,
        mode: number,
    ): void;
    export function writeFileAsync(
        path: string,
        bytes: Uint8Array,
        flags: number,
        mode: number,
    ): Promise<void>;
    export function pathSync(
        operation: number,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): any;
    export function pathAsync(
        operation: number,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): Promise<any>;
    export function fsConstants(): Record<string, number>;
    export function internalModuleStat(path: string): number;
}
