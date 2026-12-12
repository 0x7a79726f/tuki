// `Crypto.prototype.getRandomValues`. It is separate from the algorithms so that
// randomness-only applications do not compile them. `tuki:crypto/interfaces` loads
// this module on the first call.
import { randomFill } from 'tuki:crypto/ops';
import { primordials } from 'tuki:core/primordials';
import { isCrypto } from 'tuki:crypto/interfaces';
import { checkBrand, requiredArguments } from 'tuki:webidl/interfaces';
import { toArrayBufferView } from 'tuki:webidl/conversions';

const {
    Uint8Array,
    DOMException,
    QuotaExceededError,
    ArrayPrototypeIncludes,
    ObjectFreeze,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayTag,
} = primordials;

const integerArrays: readonly string[] = ObjectFreeze([
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'BigInt64Array',
    'BigUint64Array',
]);

const MAX_RANDOM_BYTES = 65536;

export function getRandomValues<T extends ArrayBufferView>(
    self: unknown,
    count: number,
    array: T,
): T {
    checkBrand(self, isCrypto, 'Crypto');
    requiredArguments(count, 1, "Failed to execute 'getRandomValues' on 'Crypto'");
    toArrayBufferView(array, 'array');

    const tag = TypedArrayTag(array);

    if (tag === undefined || !ArrayPrototypeIncludes(integerArrays, tag)) {
        throw new DOMException(
            'The data argument must be an integer-type TypedArray',
            'TypeMismatchError',
        );
    }

    const byteLength = TypedArrayByteLength(array);

    if (byteLength > MAX_RANDOM_BYTES) {
        throw new QuotaExceededError('The requested length exceeds 65,536 bytes');
    }

    if (byteLength !== 0) {
        const bytes =
            tag === 'Uint8Array'
                ? (array as unknown as Uint8Array)
                : new Uint8Array(TypedArrayBuffer(array), TypedArrayByteOffset(array), byteLength);

        randomFill(bytes);
    }

    return array;
}
