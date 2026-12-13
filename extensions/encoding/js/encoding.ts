import {
    nodeEncode,
    nodeDecode,
    createTextDecoder,
    textDecode,
    textDecoderEncoding,
} from 'tuki:encoding/ops';
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { nativeBytes, isDetached } from 'tuki:encoding/bytes';
import { defineInterface, illegalInvocation, requiredArguments } from 'tuki:webidl/interfaces';

type Conversions = typeof import('tuki:webidl/conversions');

type Converter<T> = (value: unknown, context: string) => T;

// The conversions these interfaces use. Reading a property of a module namespace is
// slower than reading a plain object, so the functions are copied out once.
interface Converters {
    readonly toDOMString: Converter<string>;
    readonly toUSVString: Converter<string>;
    readonly toAllowSharedBufferSource: Converter<ArrayBufferView | ArrayBuffer>;
    readonly toTypedArray: Conversions['toTypedArray'];
    readonly ALLOW_SHARED: number;
    readonly toTextDecoderOptions: Converter<TextDecoderOptions>;
    readonly toTextDecodeOptions: Converter<TextDecodeOptions>;
}

const {
    Uint8Array,
    StringPrototypeToWellFormed,
    StringPrototypeCharCodeAt,
    DOMException: IntrinsicDOMException,
} = primordials;

// Applications that never call these APIs do not compile the Web IDL conversions.
// Methods load them before reading any argument, so the first call converts arguments
// in the same order as later calls. Hot paths read the cache before calling
// `converters()` to skip a function call.
const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
let convertersCache: Converters | undefined;

function converters(): Converters {
    if (convertersCache !== undefined) {
        return convertersCache;
    }

    const webidl = loadConversions();

    convertersCache = {
        toDOMString: webidl.toDOMString,
        toUSVString: webidl.toUSVString,
        toAllowSharedBufferSource: webidl.toAllowSharedBufferSource,
        toTypedArray: webidl.toTypedArray,
        ALLOW_SHARED: webidl.ALLOW_SHARED,
        toTextDecoderOptions: webidl.createDictionaryConverter('TextDecoderOptions', [
            { key: 'fatal', converter: webidl.toBoolean, defaultValue: false },
            { key: 'ignoreBOM', converter: webidl.toBoolean, defaultValue: false },
        ]),
        toTextDecodeOptions: webidl.createDictionaryConverter('TextDecodeOptions', [
            { key: 'stream', converter: webidl.toBoolean, defaultValue: false },
        ]),
    };

    return convertersCache;
}

// Brand checks for hot methods. They test the private field directly instead of going
// through a shared helper, which costs measurable time per call. Functions never carry
// the brand, so only objects need the field test.
let checkTextEncoder: (value: unknown) => void;
let checkTextDecoder: (value: unknown) => void;

// Internal access for TextDecoderStream, which must not call methods that user code can
// replace on the prototype.
export let decodeWith: (decoder: TextDecoder, bytes: Uint8Array, stream: boolean) => string;
export let decoderEncoding: (decoder: TextDecoder) => string;
export let decoderFatal: (decoder: TextDecoder) => boolean;
export let decoderIgnoreBOM: (decoder: TextDecoder) => boolean;

export class TextEncoder {
    #brand = true;

    static {
        checkTextEncoder = (value) => {
            if (typeof value !== 'object' || value === null || !(#brand in value)) {
                throw illegalInvocation('TextEncoder');
            }
        };
    }

    get encoding() {
        checkTextEncoder(this);

        return 'utf-8';
    }

    encode(input: unknown = ''): Uint8Array {
        checkTextEncoder(this);

        return nodeEncode((convertersCache ?? converters()).toUSVString(input, 'input'), 'utf8');
    }

    encodeInto(source: unknown, destination: unknown): { read: number; written: number } {
        checkTextEncoder(this);

        const convert = convertersCache ?? converters();

        requiredArguments(arguments.length, 2, "Failed to execute 'encodeInto' on 'TextEncoder'");
        source = convert.toUSVString(source, 'source');
        // `[AllowShared] Uint8Array`.
        destination = convert.toTypedArray<Uint8Array>(
            destination,
            'Uint8Array',
            'destination',
            convert.ALLOW_SHARED,
        );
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

    static {
        checkTextDecoder = (value) => {
            if (typeof value !== 'object' || value === null || !(#state in value)) {
                throw illegalInvocation('TextDecoder');
            }
        };
        decodeWith = (decoder, bytes, stream) => textDecode(decoder.#state, bytes, stream);
        decoderEncoding = (decoder) => textDecoderEncoding(decoder.#state);
        decoderFatal = (decoder) => decoder.#fatal;
        decoderIgnoreBOM = (decoder) => decoder.#ignoreBOM;
    }

    constructor(label: unknown = 'utf-8', options: unknown = undefined) {
        const convert = convertersCache ?? converters();
        const encodingLabel = convert.toDOMString(label, 'label');
        const decoderOptions = convert.toTextDecoderOptions(options, 'options');

        this.#fatal = decoderOptions.fatal;
        this.#ignoreBOM = decoderOptions.ignoreBOM;
        // Native strings must be well formed. A label with lone surrogates matches no
        // encoding either way.
        this.#state = createTextDecoder(
            StringPrototypeToWellFormed(encodingLabel),
            this.#fatal,
            this.#ignoreBOM,
        );
    }

    get encoding() {
        checkTextDecoder(this);

        return textDecoderEncoding(this.#state);
    }

    get fatal() {
        checkTextDecoder(this);

        return this.#fatal;
    }

    get ignoreBOM() {
        checkTextDecoder(this);

        return this.#ignoreBOM;
    }

    decode(input: unknown = undefined, options: unknown = undefined) {
        checkTextDecoder(this);

        const convert = convertersCache ?? converters();
        const source =
            input === undefined ? undefined : convert.toAllowSharedBufferSource(input, 'input');
        const { stream } = convert.toTextDecodeOptions(options, 'options');
        const bytes = source === undefined ? new Uint8Array(0) : nativeBytes(source, true);

        return textDecode(this.#state, bytes, stream);
    }
}

// UTF-8 encoding of a string whose lone surrogates were already replaced.
export function encodeUtf8(input: string): Uint8Array {
    return nodeEncode(input, 'utf8');
}

function invalidCharacter() {
    return new IntrinsicDOMException('Invalid character', 'InvalidCharacterError');
}

export function btoa(data): string {
    const convert = convertersCache ?? converters();

    requiredArguments(arguments.length, 1, "Failed to execute 'btoa'");
    data = convert.toDOMString(data, 'data');

    const bytes = new Uint8Array(data.length);

    for (let i = 0; i < data.length; i++) {
        const code = StringPrototypeCharCodeAt(data, i);

        if (code > 255) throw invalidCharacter();
        bytes[i] = code;
    }

    return nodeDecode(bytes, 'base64');
}

export function atob(data): string {
    const convert = convertersCache ?? converters();

    requiredArguments(arguments.length, 1, "Failed to execute 'atob'");
    data = convert.toDOMString(data, 'data');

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

defineInterface(TextEncoder.prototype, 'TextEncoder', ['encoding', 'encode', 'encodeInto']);
defineInterface(TextDecoder.prototype, 'TextDecoder', ['encoding', 'fatal', 'ignoreBOM', 'decode']);
