declare module 'tuki:fs/ops' {
    export function readFileSync(path: string): Uint8Array;
    export function writeFileSync(path: string, bytes: Uint8Array): void;
    export function readFileAsync(path: string): Promise<Uint8Array>;
    export function writeFileAsync(path: string, bytes: Uint8Array): Promise<void>;
}
