declare module 'tuki:core/ops' {
    export function print(value: string, error: boolean): void;

    export function readFileSync(path: string): Uint8Array;
    export function writeFileSync(path: string, bytes: Uint8Array): void;
    export function readFileAsync(path: string): Promise<Uint8Array>;
    export function writeFileAsync(path: string, bytes: Uint8Array): Promise<void>;

    export function scheduleTimer(callback: () => void, delay: number, repeat: boolean): number;
    export function scheduleImmediate(callback: () => void): number;
    export function cancelTimer(id: number, immediate: boolean): void;
    export function enqueueMicrotask(callback: () => void): void;

    export function nodeEncode(value: string, encoding: string): Uint8Array;
    export function nodeDecode(bytes: Uint8Array, encoding: string): string;
    export function utf8ByteLength(value: string): number;
    export function validateBytes(bytes: Uint8Array, utf8: boolean): boolean;

    const decoderBrand: unique symbol;

    export interface NativeDecoder {
        readonly [decoderBrand]: true;
    }

    export function createTextDecoder(
        label: string,
        fatal: boolean,
        ignoreBOM: boolean,
    ): NativeDecoder;
    export function textDecoderEncoding(decoder: NativeDecoder): string;
    export function textDecode(decoder: NativeDecoder, bytes: Uint8Array, stream: boolean): string;
}
