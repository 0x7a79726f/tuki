// TextEncoderStream and TextDecoderStream from the Encoding Standard:
// https://encoding.spec.whatwg.org/#interface-textencoderstream
// https://encoding.spec.whatwg.org/#interface-textdecoderstream
//
// Both reuse the encoder and decoder of the encoding extension and the transform streams of
// the streams extension. The transform algorithms call internal functions, so replacing
// methods on TextDecoder.prototype or TransformStream.prototype does not affect them.
import { defineGlobal } from 'tuki:core/bootstrap';
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import {
    TextDecoder,
    decodeWith,
    decoderEncoding,
    decoderFatal,
    decoderIgnoreBOM,
    encodeUtf8,
} from 'tuki:encoding/mod';
import { nativeBytes } from 'tuki:encoding/bytes';
import {
    createTransformStream,
    enqueue,
    transformReadable,
    transformWritable,
} from 'tuki:streams/private';
import type { ReadableStream, TransformStream, WritableStream } from 'tuki:streams/private';
import { defineInterface, illegalInvocation } from 'tuki:webidl/interfaces';

type Conversions = typeof import('tuki:webidl/conversions');

const { StringPrototypeCharCodeAt, StringPrototypeSlice, StringPrototypeToWellFormed, Uint8Array } =
    primordials;

const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
let conversions: Conversions | undefined;

function convert(): Conversions {
    conversions ??= loadConversions();

    return conversions;
}

let encoderStreamState: (value: unknown) => EncoderStreamState;
let decoderStreamState: (value: unknown) => DecoderStreamState;

interface EncoderStreamState {
    // A leading surrogate from the end of the previous chunk.
    leadingSurrogate: string | null;
    transform: TransformStream;
}

interface DecoderStreamState {
    decoder: TextDecoder;
    transform: TransformStream;
}

// https://encoding.spec.whatwg.org/#encode-and-enqueue-a-chunk
function encodeAndEnqueue(state: EncoderStreamState, chunk: unknown, controller: object): void {
    let input = convert().toDOMString(chunk, 'chunk');

    if (state.leadingSurrogate !== null) {
        input = state.leadingSurrogate + input;
        state.leadingSurrogate = null;
    }

    const last = StringPrototypeCharCodeAt(input, input.length - 1);

    // A leading surrogate at the end may pair with the first code unit of the next chunk.
    if (last >= 0xd800 && last <= 0xdbff) {
        state.leadingSurrogate = StringPrototypeSlice(input, input.length - 1);
        input = StringPrototypeSlice(input, 0, input.length - 1);
    }

    if (input.length === 0) {
        return;
    }

    enqueue(controller, encodeUtf8(StringPrototypeToWellFormed(input)));
}

// https://encoding.spec.whatwg.org/#encode-and-flush
function encodeAndFlush(state: EncoderStreamState, controller: object): void {
    if (state.leadingSurrogate !== null) {
        state.leadingSurrogate = null;
        enqueue(controller, new Uint8Array([0xef, 0xbf, 0xbd]));
    }
}

export class TextEncoderStream {
    #state: EncoderStreamState;

    constructor() {
        const state: EncoderStreamState = {
            leadingSurrogate: null,
            transform: undefined,
        };

        state.transform = createTransformStream(
            (chunk, controller) => encodeAndEnqueue(state, chunk, controller),
            (controller) => encodeAndFlush(state, controller),
        );
        this.#state = state;
    }

    static {
        encoderStreamState = (value) => {
            if (typeof value !== 'object' || value === null || !(#state in value)) {
                throw illegalInvocation('TextEncoderStream');
            }

            return (value as TextEncoderStream).#state;
        };
    }

    get encoding(): string {
        encoderStreamState(this);

        return 'utf-8';
    }

    get readable(): ReadableStream {
        return transformReadable(encoderStreamState(this).transform);
    }

    get writable(): WritableStream {
        return transformWritable(encoderStreamState(this).transform);
    }
}

// https://encoding.spec.whatwg.org/#decode-and-enqueue-a-chunk
function decodeAndEnqueue(state: DecoderStreamState, chunk: unknown, controller: object): void {
    const source = convert().toAllowSharedBufferSource(chunk, 'chunk');
    const output = decodeWith(state.decoder, nativeBytes(source, true), true);

    if (output.length > 0) {
        enqueue(controller, output);
    }
}

// https://encoding.spec.whatwg.org/#flush-and-enqueue
function flushAndEnqueue(state: DecoderStreamState, controller: object): void {
    const output = decodeWith(state.decoder, new Uint8Array(0), false);

    if (output.length > 0) {
        enqueue(controller, output);
    }
}

export class TextDecoderStream {
    #state: DecoderStreamState;

    constructor(label: unknown = 'utf-8', options: unknown = undefined) {
        // The TextDecoder constructor converts the arguments and rejects unknown labels
        // with a RangeError, exactly as this constructor must.
        const state: DecoderStreamState = {
            decoder: new TextDecoder(label, options),
            transform: undefined,
        };

        state.transform = createTransformStream(
            (chunk, controller) => decodeAndEnqueue(state, chunk, controller),
            (controller) => flushAndEnqueue(state, controller),
        );
        this.#state = state;
    }

    static {
        decoderStreamState = (value) => {
            if (typeof value !== 'object' || value === null || !(#state in value)) {
                throw illegalInvocation('TextDecoderStream');
            }

            return (value as TextDecoderStream).#state;
        };
    }

    get encoding(): string {
        return decoderEncoding(decoderStreamState(this).decoder);
    }

    get fatal(): boolean {
        return decoderFatal(decoderStreamState(this).decoder);
    }

    get ignoreBOM(): boolean {
        return decoderIgnoreBOM(decoderStreamState(this).decoder);
    }

    get readable(): ReadableStream {
        return transformReadable(decoderStreamState(this).transform);
    }

    get writable(): WritableStream {
        return transformWritable(decoderStreamState(this).transform);
    }
}

defineInterface(TextEncoderStream.prototype, 'TextEncoderStream', [
    'encoding',
    'readable',
    'writable',
]);
defineInterface(TextDecoderStream.prototype, 'TextDecoderStream', [
    'encoding',
    'fatal',
    'ignoreBOM',
    'readable',
    'writable',
]);

defineGlobal('TextEncoderStream', TextEncoderStream);
defineGlobal('TextDecoderStream', TextDecoderStream);
