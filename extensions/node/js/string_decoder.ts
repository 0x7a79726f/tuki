import { primordials } from 'tuki:core/primordials';
import { byteView } from 'tuki:encoding/bytes';
import { bufferToString, fromBytes, encodingName } from 'tuki:node/buffer';
import { codedError, invalidArgType } from 'tuki:node/errors';

const {
    Uint8Array,
    TypedArraySet,
    TypedArraySubarray,
    TypedArrayLength,
    ArrayBufferIsView,
    ReflectApply,
    ObjectDefineProperty,
    String: StringCtor,
    TypeError,
    MathMin,
} = primordials;

function decode(bytes: Uint8Array, encoding: string): string {
    return ReflectApply(bufferToString, bytes, [encoding]);
}

function utf8Width(byte: number): number {
    if (byte <= 0x7f) return 1;
    if ((byte & 0xe0) === 0xc0) return 2;
    if ((byte & 0xf0) === 0xe0) return 3;
    if ((byte & 0xf8) === 0xf0) return 4;
    return 0;
}

function isContinuation(byte: number): boolean {
    return (byte & 0xc0) === 0x80;
}

export class StringDecoder {
    encoding: string;
    #pending = new Uint8Array(4);
    #length = 0;
    #total = 0;

    constructor(encoding?: string) {
        try {
            this.encoding = encodingName(encoding == null ? undefined : encoding);
        } catch {
            throw codedError(
                TypeError,
                'ERR_UNKNOWN_ENCODING',
                'Unknown encoding: ' + StringCtor(encoding),
            );
        }
    }

    get lastNeed(): number {
        return this.#total - this.#length;
    }
    get lastTotal(): number {
        return this.#total;
    }
    get lastChar() {
        return fromBytes(new Uint8Array(this.#pending));
    }

    #store(bytes: Uint8Array, start: number, total: number) {
        const remaining = TypedArraySubarray(bytes, start);
        this.#length = TypedArrayLength(remaining);
        this.#total = total;
        TypedArraySet(this.#pending, remaining, 0);
    }

    #flush(): string {
        const value = decode(TypedArraySubarray(this.#pending, 0, this.#length), this.encoding);
        this.#length = 0;
        this.#total = 0;
        return value;
    }

    write(input: string | ArrayBufferView): string {
        if (typeof input === 'string') return input;
        if (!ArrayBufferIsView(input)) {
            throw invalidArgType('buf', 'an instance of Buffer, TypedArray, or DataView', input);
        }
        const bytes = byteView(input);
        const length = TypedArrayLength(bytes);
        if (length === 0) return '';

        let offset = 0;
        let result = '';
        const encoding = this.encoding;
        if (this.#length !== 0) {
            const available = MathMin(this.#total - this.#length, length);
            while (offset < available) {
                if (encoding === 'utf8' && !isContinuation(bytes[offset])) break;
                this.#pending[this.#length++] = bytes[offset++];
            }
            if (this.#length === this.#total || offset < available) {
                result = this.#flush();
            } else {
                return '';
            }
        }

        if (offset === length) return result;
        let end = length;
        if (encoding === 'utf8') {
            // Only an incomplete sequence at the end of this chunk needs buffering.
            // Even invalid leading bytes C0/C1/F5-F7 are retained until a complete
            // sequence or a non-continuation arrives, as in Node's StringDecoder.
            let start = length - 1;
            while (start > offset && length - start < 4 && isContinuation(bytes[start])) start--;
            const width = utf8Width(bytes[start]);
            if (width > 1 && length - start < width) {
                this.#store(bytes, start, width);
                end = start;
            }
        } else if (encoding === 'utf16le') {
            const remaining = length - offset;
            if (remaining % 2 !== 0) {
                end = length - 1;
                this.#store(bytes, end, 2);
            } else if (remaining >= 2) {
                const last = bytes[length - 2] | (bytes[length - 1] << 8);
                if (last >= 0xd800 && last <= 0xdbff) {
                    end = length - 2;
                    this.#store(bytes, end, 4);
                }
            }
        } else if (encoding === 'base64' || encoding === 'base64url') {
            const tail = (length - offset) % 3;
            if (tail !== 0) {
                end = length - tail;
                this.#store(bytes, end, 3);
            }
        }
        return result + decode(TypedArraySubarray(bytes, offset, end), encoding);
    }

    end(input?: string | ArrayBufferView): string {
        const result = input === undefined ? '' : this.write(input);
        return this.#length === 0 ? result : result + this.#flush();
    }
}

// Node exposes these methods and compatibility accessors as enumerable properties.
const members = ['write', 'end', 'lastNeed', 'lastTotal', 'lastChar'];
for (let i = 0; i < members.length; i++) {
    ObjectDefineProperty(StringDecoder.prototype, members[i], { enumerable: true });
}

export default { StringDecoder };
