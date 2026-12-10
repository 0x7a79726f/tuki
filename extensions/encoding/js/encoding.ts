import {
    nodeEncode,
    nodeDecode,
    createTextDecoder,
    textDecode,
    textDecoderEncoding,
} from 'tuki:encoding/ops';
import { primordials } from 'tuki:core/primordials';
import {
    nativeBytes,
    isUint8Array,
    isArrayBuffer,
    isDetached,
    toDOMString,
    dictionary,
} from 'tuki:encoding/bytes';

const {
    Uint8Array,
    TypeError,
    ObjectDefineProperty,
    SymbolToStringTag,
    StringPrototypeToWellFormed,
    StringPrototypeCharCodeAt,
    DOMException: IntrinsicDOMException,
} = primordials;

export class TextEncoder {
    #brand = true;

    get encoding() {
        this.#brand;

        return 'utf-8';
    }

    encode(input: unknown = ''): Uint8Array {
        this.#brand;

        return nodeEncode(StringPrototypeToWellFormed(toDOMString(input)), 'utf8');
    }

    encodeInto(source: unknown, destination: Uint8Array): { read: number; written: number } {
        this.#brand;

        if (arguments.length < 2) throw new TypeError('Two arguments are required');
        source = toDOMString(source);

        if (!isUint8Array(destination)) throw new TypeError('Expected a Uint8Array destination');
        // Detached destinations have zero capacity; shared writes stay in JavaScript.

        const output = nativeDestination(destination);
        const capacity = TypedArrayByteLength(output);
        let read = 0;
        let written = 0;

        while (read < (source as string).length) {
            let code = StringPrototypeCharCodeAt(source, read);
            let units = 1;

            if (code >= 0xd800 && code <= 0xdbff) {
                const next = StringPrototypeCharCodeAt(source, read + 1);

                if (next >= 0xdc00 && next <= 0xdfff) {
                    code = 0x10000 + ((code - 0xd800) << 10) + next - 0xdc00;
                    units = 2;
                } else code = 0xfffd;
            } else if (code >= 0xdc00 && code <= 0xdfff) code = 0xfffd;

            let size = 4;

            if (code < 0x80) size = 1;
            else if (code < 0x800) size = 2;
            else if (code < 0x10000) size = 3;

            if (written + size > capacity) break;

            if (size === 1) output[written++] = code;
            else {
                if (size === 2) output[written++] = 0xc0 | (code >> 6);
                else {
                    if (size === 4) output[written++] = 0xf0 | (code >> 18);
                    output[written++] =
                        (size === 4 ? 0x80 : 0xe0) | ((code >> 12) & (size === 4 ? 63 : 15));
                    output[written++] = 0x80 | ((code >> 6) & 63);
                }
                output[written++] = 0x80 | (code & 63);
            }
            read += units;
        }

        return { read, written };
    }
}

const { TypedArrayBuffer, TypedArrayByteOffset, TypedArrayByteLength } = primordials;

function nativeDestination(value) {
    const buffer = TypedArrayBuffer(value);

    if (isDetached(buffer)) return new Uint8Array(0);

    return new Uint8Array(buffer, TypedArrayByteOffset(value), TypedArrayByteLength(value));
}

export class TextDecoder {
    #state;
    #fatal;
    #ignoreBOM;

    constructor(label = 'utf-8', options: TextDecoderOptions = {}) {
        label = StringPrototypeToWellFormed(toDOMString(label));
        options = dictionary(options);
        this.#fatal = !!options.fatal;
        this.#ignoreBOM = !!options.ignoreBOM;
        this.#state = createTextDecoder(label, this.#fatal, this.#ignoreBOM);
    }

    get encoding() {
        return textDecoderEncoding(this.#state);
    }
    get fatal() {
        return this.#fatal;
    }
    get ignoreBOM() {
        return this.#ignoreBOM;
    }

    decode(input = undefined, options: TextDecodeOptions = {}) {
        const state = this.#state;

        if (input !== undefined && !primordials.ArrayBufferIsView(input) && !isArrayBuffer(input)) {
            throw new TypeError('Expected an ArrayBuffer or ArrayBuffer view');
        }
        options = dictionary(options);

        const stream = !!options.stream;
        const bytes = input === undefined ? new Uint8Array(0) : nativeBytes(input, true);

        return textDecode(state, bytes, stream);
    }
}

ObjectDefineProperty(TextEncoder.prototype, SymbolToStringTag, {
    value: 'TextEncoder',
    configurable: true,
});
ObjectDefineProperty(TextDecoder.prototype, SymbolToStringTag, {
    value: 'TextDecoder',
    configurable: true,
});

function invalidCharacter() {
    return new IntrinsicDOMException('Invalid character', 'InvalidCharacterError');
}

export function btoa(data) {
    if (arguments.length === 0) throw new TypeError('One argument is required');
    data = toDOMString(data);

    const bytes = new Uint8Array(data.length);

    for (let i = 0; i < data.length; i++) {
        const code = StringPrototypeCharCodeAt(data, i);

        if (code > 255) throw invalidCharacter();
        bytes[i] = code;
    }

    return nodeDecode(bytes, 'base64');
}

export function atob(data) {
    if (arguments.length === 0) throw new TypeError('One argument is required');
    data = toDOMString(data);

    let normalized = '';

    for (let i = 0; i < data.length; i++) {
        const code = StringPrototypeCharCodeAt(data, i);

        if (code === 9 || code === 10 || code === 12 || code === 13 || code === 32) continue;
        normalized += data[i];
    }

    let end = normalized.length;

    if (end % 4 === 0) {
        if (normalized[end - 1] === '=') end--;

        if (normalized[end - 1] === '=') end--;
    }

    if (end % 4 === 1) throw invalidCharacter();

    for (let i = 0; i < end; i++) {
        const c = StringPrototypeCharCodeAt(normalized, i);

        if (!(
            (c >= 65 && c <= 90) ||
            (c >= 97 && c <= 122) ||
            (c >= 48 && c <= 57) ||
            c === 43 ||
            c === 47
        ))
            throw invalidCharacter();
    }

    return nodeDecode(nodeEncode(normalized, 'base64'), 'latin1');
}

// Web IDL operations and attributes are enumerable on interface prototypes.
for (const [prototype, names] of [
    [TextEncoder.prototype, ['encoding', 'encode', 'encodeInto']],
    [TextDecoder.prototype, ['encoding', 'fatal', 'ignoreBOM', 'decode']],
] as const) {
    for (const name of names) ObjectDefineProperty(prototype, name, { enumerable: true });
}
