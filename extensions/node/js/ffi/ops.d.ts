declare module 'tuki:node-ffi/ops' {
    export function ffiOpen(path: string | null): unknown;
    export function ffiClose(handle: unknown): void;
    export function ffiSymbol(handle: unknown, name: string): string;
    export function ffiPrepare(
        handle: unknown,
        name: string,
        args: string[],
        result: string,
    ): [unknown, string];
    export function ffiInvoke(
        handle: unknown,
        prepared: unknown,
        args: unknown[],
        roots: unknown[],
    ): unknown;
    export function ffiRawPointer(bytes: Uint8Array): string;
    export function ffiRead(pointer: string, offset: number, kind: string): number | string;
    export function ffiWrite(
        pointer: string,
        offset: number,
        kind: string,
        value: number | string,
    ): void;
    export function ffiString(pointer: string): string | undefined;
    export function ffiCopy(pointer: string, length: number): ArrayBuffer;
    export function ffiExport(pointer: string, length: number, bytes: Uint8Array): void;
    export function ffiPointerBits(): number;
    export function ffiCharSigned(): boolean;
    export function ffiSuffix(): string;
}
