declare module 'tuki:encoding/ops' {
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
