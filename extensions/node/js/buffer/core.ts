import { nodeEncode, nodeDecode, utf8ByteLength, validateBytes } from 'tuki:encoding/ops';
import { primordials } from 'tuki:core/primordials';
import { byteView, nativeBytes, isArrayBuffer, isUint8Array } from 'tuki:encoding/bytes';
import { atob, btoa } from 'tuki:encoding/mod';
import { Blob, File } from 'tuki:blob/interfaces';

const {
    Uint8Array,
    Uint8ArrayPrototype,
    ArrayBufferIsView,
    TypedArrayBuffer,
    TypedArrayByteOffset,
    TypedArrayByteLength,
    TypedArrayLength,
    TypedArrayTag,
    TypedArraySet,
    ObjectSetPrototypeOf,
    ObjectDefineProperty,
    ObjectCreate,
    ArrayIsArray,
    StringPrototypeToLowerCase,
    StringPrototypeToWellFormed,
    StringPrototypeCharCodeAt,
    StringFromCharCode,
    NumberIsNaN,
    NumberIsFinite,
    NumberIsInteger,
    MathTrunc,
    SymbolFor,
    MathMin,
    MathMax,
    TypeError,
    RangeError,
    Number,
    SymbolToPrimitive,
    SymbolSpecies,
    FunctionPrototypeSymbolHasInstance,
    DataView,
    DataViewMethods,
    ReflectApply,
    BigInt,
} = primordials;

export const kMaxLength = 0x7fffffff;
export const kStringMaxLength = 0x3fffffff;
export const constants = primordials.ObjectFreeze({
    MAX_LENGTH: kMaxLength,
    MAX_STRING_LENGTH: kStringMaxLength,
});
export const INSPECT_MAX_BYTES = 50;

export function encodingName(value, fallback = false) {
    if (value === undefined || value === '' || (fallback && typeof value !== 'string'))
        return 'utf8';

    if (typeof value !== 'string') throw new TypeError('Unknown encoding');

    switch (StringPrototypeToLowerCase(value)) {
        case 'utf8':
        case 'utf-8':
            return 'utf8';
        case 'utf16le':
        case 'utf-16le':
        case 'ucs2':
        case 'ucs-2':
            return 'utf16le';
        case 'latin1':
        case 'binary':
            return 'latin1';
        case 'ascii':
            return 'ascii';
        case 'base64':
            return 'base64';
        case 'base64url':
            return 'base64url';
        case 'hex':
            return 'hex';
        default:
            throw new TypeError(`Unknown encoding: ${value}`);
    }
}

function size(value) {
    if (typeof value !== 'number') throw new TypeError('Size must be a number');

    if (!NumberIsFinite(value) || value < 0 || value > kMaxLength)
        throw new RangeError('Invalid buffer size');

    return MathTrunc(value);
}

function integer(value, name, maximum, minimum = 0) {
    if (typeof value !== 'number') throw new TypeError(`${name} must be a number`);

    if (!NumberIsInteger(value) || value < minimum || value > maximum)
        throw new RangeError(`${name} is out of range`);

    return value;
}

function lengthOf(value) {
    return TypedArrayLength(value);
}

function view(value, start = 0, end = lengthOf(value)) {
    return new Uint8Array(
        TypedArrayBuffer(value),
        TypedArrayByteOffset(value) + start,
        MathMax(end - start, 0),
    );
}

function oneByte(value) {
    const bytes = new Uint8Array(1);

    bytes[0] = value;

    return bytes;
}

function wrap(value) {
    return ObjectSetPrototypeOf(value, Buffer.prototype);
}

function checkBytes(value) {
    if (!isUint8Array(value)) throw new TypeError('Expected a Buffer or Uint8Array');

    return value;
}

function encode(value, encoding) {
    if (encoding === 'utf16le' || encoding === 'latin1' || encoding === 'ascii') {
        const wide = encoding === 'utf16le';
        const bytes = new Uint8Array(value.length * (wide ? 2 : 1));

        for (let i = 0; i < value.length; i++) {
            const code = StringPrototypeCharCodeAt(value, i);

            bytes[wide ? i * 2 : i] = code;

            if (wide) bytes[i * 2 + 1] = code >> 8;
        }

        return bytes;
    }

    if (encoding === 'base64' || encoding === 'base64url' || encoding === 'hex') {
        // Node's binary string decoders consume the low byte of each UTF-16 code unit.
        for (let i = 0; i < value.length; i++) {
            if (StringPrototypeCharCodeAt(value, i) > 255) {
                let binary = '';

                for (let j = 0; j < value.length; j++)
                    binary += StringFromCharCode(StringPrototypeCharCodeAt(value, j) & 255);
                value = binary;
                break;
            }
        }
    } else value = StringPrototypeToWellFormed(value);

    return nodeEncode(value, encoding);
}

export function Buffer(value, encodingOrOffset?, length?) {
    if (typeof value === 'number') {
        if (typeof encodingOrOffset === 'string') throw new TypeError('Invalid Buffer arguments');

        return bufferAlloc(value);
    }

    return bufferFrom(value, encodingOrOffset, length);
}

ObjectSetPrototypeOf(Buffer, Uint8Array);
Buffer.prototype = ObjectCreate(Uint8ArrayPrototype, {
    constructor: { value: Buffer, writable: true, configurable: true },
});
ObjectDefineProperty(Buffer, SymbolSpecies, {
    get() {
        return Buffer;
    },
    configurable: true,
});
Buffer.poolSize = 8192;

Buffer.from = function from(value, encodingOrOffset?, length?) {
    if (typeof value === 'string') return wrap(encode(value, encodingName(encodingOrOffset, true)));

    if (!ArrayBufferIsView(value) && isArrayBuffer(value)) {
        let offset = encodingOrOffset === undefined ? 0 : +encodingOrOffset;

        if (NumberIsNaN(offset)) offset = 0;

        if (offset < 0) throw new RangeError('Offset is out of range');

        const bytes = new Uint8Array(
            value,
            MathTrunc(offset),
            length === undefined ? undefined : MathMax(0, MathTrunc(+length) || 0),
        );

        return wrap(bytes);
    }

    if (value === null || typeof value !== 'object') {
        throw new TypeError('Expected a string, Buffer, ArrayBuffer, Array, or array-like object');
    }

    const tag = TypedArrayTag(value);

    if (tag !== undefined) return wrap(new Uint8Array(value));

    const primitive = value.valueOf?.();

    if (primitive !== undefined && primitive !== value)
        return bufferFrom(primitive, encodingOrOffset, length);

    if (value.length !== undefined || ArrayBufferIsView(value)) {
        const count =
            typeof value.length === 'number' && !NumberIsNaN(value.length)
                ? size(MathMax(value.length, 0))
                : 0;
        const result = bufferAlloc(count);

        for (let i = 0; i < count; i++) result[i] = value[i];

        return result;
    }

    if (value.type === 'Buffer' && ArrayIsArray(value.data)) return bufferFrom(value.data);

    if (typeof value[SymbolToPrimitive] === 'function')
        return bufferFrom(value[SymbolToPrimitive]('string'), encodingOrOffset, length);
    throw new TypeError('Invalid Buffer source');
};

Buffer.alloc = function alloc(length, fill = 0, encoding?) {
    const result = wrap(new Uint8Array(size(length)));

    if (length > 0) ReflectApply(methods.fill, result, [fill, 0, lengthOf(result), encoding]);

    return result;
};
Buffer.allocUnsafe = function allocUnsafe(length) {
    return wrap(new Uint8Array(size(length)));
};
Buffer.allocUnsafeSlow = Buffer.allocUnsafe;

export function SlowBuffer(length) {
    return bufferAlloc(+length || 0);
}

Buffer.isBuffer = function isBuffer(value) {
    return FunctionPrototypeSymbolHasInstance(Buffer, value);
};
Buffer.isEncoding = function isEncoding(value) {
    if (typeof value !== 'string' || value === '') return false;

    try {
        encodingName(value);

        return true;
    } catch {
        return false;
    }
};
Buffer.byteLength = function byteLength(value, encoding) {
    if (ArrayBufferIsView(value) || isArrayBuffer(value)) return byteView(value).length;

    if (typeof value !== 'string') throw new TypeError('Expected a string or BufferSource');

    let name;

    try {
        name = encodingName(encoding, true);
    } catch {
        name = 'utf8';
    }

    if (name === 'utf16le') return value.length * 2;

    if (name === 'latin1' || name === 'ascii') return value.length;

    if (name === 'hex') return value.length >>> 1;

    if (name === 'base64' || name === 'base64url') {
        let length = value.length;

        if (value[length - 1] === '=') length--;

        if (value[length - 1] === '=') length--;

        return MathTrunc((length * 3) / 4);
    }

    return utf8ByteLength(StringPrototypeToWellFormed(value));
};
Buffer.copyBytesFrom = function copyBytesFrom(value, offset = 0, length = undefined) {
    if (TypedArrayTag(value) === undefined) throw new TypeError('Expected a TypedArray');

    const count = lengthOf(value);

    integer(offset, 'offset', kMaxLength);

    if (length !== undefined) integer(length, 'length', kMaxLength);

    const start = MathMin(offset, count);
    const end = length === undefined ? count : MathMin(count, start + length);
    const elementSize = count === 0 ? 1 : TypedArrayByteLength(value) / count;
    const bytes = new Uint8Array(
        TypedArrayBuffer(value),
        TypedArrayByteOffset(value) + start * elementSize,
        (end - start) * elementSize,
    );

    return wrap(new Uint8Array(bytes));
};
Buffer.concat = function concat(list, totalLength?) {
    if (!ArrayIsArray(list)) throw new TypeError('Expected an Array of buffers');

    let length = 0;

    for (let i = 0; i < list.length; i++) length += lengthOf(checkBytes(list[i]));

    const output = bufferAllocUnsafe(
        totalLength === undefined ? size(length) : integer(totalLength, 'length', kMaxLength),
    );

    let offset = 0;

    for (let i = 0; i < list.length && offset < lengthOf(output); i++) {
        const bytes = view(list[i], 0, MathMin(lengthOf(list[i]), lengthOf(output) - offset));

        TypedArraySet(output, bytes, offset);
        offset += lengthOf(bytes);
    }

    return output;
};
Buffer.compare = function compare(a, b) {
    checkBytes(a);
    checkBytes(b);

    const aLength = lengthOf(a),
        bLength = lengthOf(b);

    for (let i = 0, length = MathMin(aLength, bLength); i < length; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }

    if (aLength === bLength) return 0;

    return aLength < bLength ? -1 : 1;
};

function relative(value, length) {
    value = MathTrunc(+value) || 0;

    return value < 0 ? MathMax(length + value, 0) : MathMin(value, length);
}

const methods = {
    toString(encoding = 'utf8', start = 0, end = lengthOf(this)) {
        const length = lengthOf(this);

        if (length === 0) return '';
        start = MathMax(0, MathMin(MathTrunc(+start) || 0, length));
        end = MathMax(0, MathMin(MathTrunc(+end) || 0, length));

        if (end <= start) return '';

        if (encoding === '') throw new TypeError('Unknown encoding');
        encoding = encodingName(encoding);

        const bytes = view(this, start, end);

        if (encoding === 'utf16le') {
            let result = '';

            for (let i = 0; i + 1 < lengthOf(bytes); i += 2)
                result += StringFromCharCode(bytes[i] | (bytes[i + 1] << 8));

            return result;
        }

        return nodeDecode(nativeBytes(bytes), encoding);
    },
    utf8Slice(start = 0, end = lengthOf(this)) {
        checkBytes(this);
        const length = lengthOf(this);
        start = MathTrunc(+start) || 0;
        end = MathTrunc(+end) || 0;

        if (start < 0 || end < 0 || start > length || end > length)
            throw new RangeError('Index out of range');

        if (end <= start) return '';
        return nodeDecode(nativeBytes(view(this, start, end)), 'utf8');
    },
    toLocaleString() {
        return ReflectApply(methods.toString, this, []);
    },
    inspect() {
        const length = lengthOf(this);

        if (length === 0) return '<Buffer >';

        const hex = '0123456789abcdef';
        let result = '<Buffer';
        const count = MathMin(length, MathMax(0, MathTrunc(bufferModule.INSPECT_MAX_BYTES) || 0));

        for (let i = 0; i < count; i++) result += ` ${hex[this[i] >> 4]}${hex[this[i] & 15]}`;

        if (count === 0) result += ' ';

        if (length > count)
            result += ` ... ${length - count} more byte${length - count === 1 ? '' : 's'}`;

        return result + '>';
    },
    toJSON() {
        const data = [];

        for (let i = 0; i < lengthOf(this); i++) data[i] = this[i];

        return { type: 'Buffer', data };
    },
    subarray(start = 0, end = lengthOf(this)) {
        const length = lengthOf(this);

        start = relative(start, length);
        end = relative(end, length);

        return wrap(view(this, start, MathMax(start, end)));
    },
    slice(start = 0, end = lengthOf(this)) {
        return ReflectApply(methods.subarray, this, [start, end]);
    },
    equals(other) {
        return bufferCompare(this, other) === 0;
    },
    compare(
        target,
        targetStart = 0,
        targetEnd = lengthOf(target),
        sourceStart = 0,
        sourceEnd = lengthOf(this),
    ) {
        checkBytes(target);
        integer(targetStart, 'targetStart', kMaxLength);
        integer(targetEnd, 'targetEnd', lengthOf(target));
        integer(sourceStart, 'sourceStart', kMaxLength);
        integer(sourceEnd, 'sourceEnd', lengthOf(this));

        return bufferCompare(
            view(
                this,
                MathMin(sourceStart, lengthOf(this)),
                MathMax(MathMin(sourceStart, lengthOf(this)), sourceEnd),
            ),
            view(
                target,
                MathMin(targetStart, lengthOf(target)),
                MathMax(MathMin(targetStart, lengthOf(target)), targetEnd),
            ),
        );
    },
    copy(target, targetStart = 0, sourceStart = 0, sourceEnd = lengthOf(this)) {
        checkBytes(target);
        targetStart = +targetStart;
        targetStart = NumberIsFinite(targetStart) ? MathTrunc(targetStart) : 0;
        sourceStart = +sourceStart;
        sourceStart = NumberIsFinite(sourceStart) ? MathTrunc(sourceStart) : 0;
        sourceEnd = +sourceEnd;
        sourceEnd = NumberIsFinite(sourceEnd) ? MathTrunc(sourceEnd) : 0;

        if (targetStart < 0 || sourceStart < 0 || sourceStart > lengthOf(this) || sourceEnd < 0)
            throw new RangeError('Offset is out of range');

        const count = MathMax(0, MathMin(sourceEnd, lengthOf(this)) - sourceStart);
        const written = MathMin(count, MathMax(0, lengthOf(target) - targetStart));

        if (written)
            TypedArraySet(target, view(this, sourceStart, sourceStart + written), targetStart);

        return written;
    },
    fill(value, offset = 0, end = lengthOf(this), encoding) {
        if (typeof offset === 'string' && typeof value === 'string') {
            encoding = offset;
            offset = 0;
            end = lengthOf(this);
        } else if (typeof end === 'string') {
            encoding = end;
            end = lengthOf(this);
        }
        integer(offset, 'offset', kMaxLength);
        integer(end, 'end', lengthOf(this));

        const length = lengthOf(this);
        let bytes;

        if (typeof value === 'string') {
            encoding = encodingName(encoding || 'utf8');
            bytes = value === '' ? oneByte(0) : encode(value, encoding);
        } else if (isUint8Array(value)) bytes = view(value);
        else bytes = oneByte(Number(value));

        if (end <= offset || offset >= length) return this;

        if (lengthOf(bytes) === 0) throw new TypeError('Invalid fill value');
        // Snapshot an aliased pattern before writes can alter it.

        if (TypedArrayBuffer(bytes) === TypedArrayBuffer(this)) bytes = new Uint8Array(bytes);

        for (let i = offset; i < end; i++) this[i] = bytes[(i - offset) % lengthOf(bytes)];

        return this;
    },
    write(string, offset = 0, length = undefined, encoding = 'utf8') {
        if (typeof string !== 'string') throw new TypeError('Expected a string');

        if (typeof offset === 'string') {
            encoding = offset;
            offset = 0;
        } else if (typeof length === 'string') {
            encoding = length;
            length = undefined;
        }
        integer(offset, 'offset', lengthOf(this));

        if (length === undefined) length = lengthOf(this) - offset;
        else integer(length, 'length', lengthOf(this));
        length = MathMin(length, lengthOf(this) - offset);
        encoding = encodingName(encoding || 'utf8');

        if (encoding === 'utf8') {
            // encodeInto never splits a scalar value or writes a partial UTF-8 sequence.
            return utf8Encoder.encodeInto(string, view(this, offset, offset + length)).written;
        }

        const bytes = encode(string, encoding);
        let written = MathMin(length, lengthOf(bytes));

        if (encoding === 'utf16le') written -= written % 2;
        TypedArraySet(
            this,
            new Uint8Array(TypedArrayBuffer(bytes), TypedArrayByteOffset(bytes), written),
            offset,
        );

        return written;
    },
    indexOf(value, byteOffset = 0, encoding) {
        return search(this, value, byteOffset, encoding, false);
    },
    lastIndexOf(value, byteOffset = undefined, encoding) {
        return search(this, value, byteOffset, encoding, true);
    },
    includes(value, byteOffset = 0, encoding) {
        return search(this, value, byteOffset, encoding, false) !== -1;
    },
    swap16() {
        return swap(this, 2);
    },
    swap32() {
        return swap(this, 4);
    },
    swap64() {
        return swap(this, 8);
    },
};

import { TextEncoder } from 'tuki:encoding/mod';

const utf8Encoder = new TextEncoder();

function search(buffer, value, offset, encoding, backward) {
    const length = lengthOf(buffer);

    if (typeof offset === 'string') {
        encoding = offset;
        offset = undefined;
    }

    let needle;

    if (typeof value === 'number') needle = oneByte(value);
    else if (typeof value === 'string') {
        if (encoding === '') throw new TypeError('Unknown encoding');
        needle = encode(value, encodingName(encoding));
    } else needle = view(checkBytes(value));

    const defaultOffset = backward ? length : 0;

    offset = offset === undefined ? defaultOffset : +offset;

    if (NumberIsNaN(offset)) offset = defaultOffset;
    offset = MathTrunc(offset);

    if (offset < 0) offset += length;

    if (lengthOf(needle) === 0) return MathMin(MathMax(offset, 0), length);

    if (backward) offset = MathMin(offset, length - lengthOf(needle));
    else offset = MathMax(0, offset);

    let wide = false;

    if (typeof value !== 'number' && typeof encoding === 'string') {
        try {
            wide = encodingName(encoding) === 'utf16le';
        } catch {}
    }

    if (wide) {
        if (length < 2 || lengthOf(needle) < 2) return -1;
        needle = new Uint8Array(
            TypedArrayBuffer(needle),
            TypedArrayByteOffset(needle),
            lengthOf(needle) - (lengthOf(needle) % 2),
        );
    }

    const step = wide ? 2 : 1;

    if (wide) offset -= offset % 2;

    for (
        let i = offset;
        backward ? i >= 0 : i + lengthOf(needle) <= length;
        i += backward ? -step : step
    ) {
        let matched = true;

        for (let j = 0; j < lengthOf(needle); j++) {
            if (buffer[i + j] !== needle[j]) {
                matched = false;
                break;
            }
        }

        if (matched) return i;
    }

    return -1;
}

function swap(buffer, width) {
    const length = lengthOf(buffer);

    if (length % width !== 0)
        throw new RangeError('Buffer size must be a multiple of the word size');

    for (let i = 0; i < length; i += width) {
        for (let j = 0; j < width / 2; j++) {
            const byte = buffer[i + j];

            buffer[i + j] = buffer[i + width - 1 - j];
            buffer[i + width - 1 - j] = byte;
        }
    }

    return buffer;
}

const methodNames = primordials.ObjectKeys(methods);

for (let i = 0; i < methodNames.length; i++) {
    const name = methodNames[i];

    ObjectDefineProperty(Buffer.prototype, name, {
        value: methods[name],
        writable: true,
        configurable: true,
        enumerable: true,
    });
}

// Node's inspector dispatches through this shared symbol, not through console.
ObjectDefineProperty(Buffer.prototype, SymbolFor('nodejs.util.inspect.custom'), {
    value: methods.inspect,
    writable: true,
    configurable: true,
    enumerable: true,
});

function dataView(buffer, offset, width) {
    integer(offset, 'offset', lengthOf(buffer) - width);

    return new DataView(TypedArrayBuffer(buffer), TypedArrayByteOffset(buffer) + offset, width);
}

function defineMethod(name, method) {
    ObjectDefineProperty(Buffer.prototype, name, {
        value: method,
        writable: true,
        configurable: true,
        enumerable: true,
    });
}

function dataViewType(suffix, width, signed, big) {
    if (big) return signed ? 'BigInt64' : 'BigUint64';

    if (suffix === 'Float') return 'Float32';

    if (suffix === 'Double') return 'Float64';

    return `${signed ? 'Int' : 'Uint'}${width * 8}`;
}

const numberFormats = [
    { suffix: 'UInt8', width: 1, signed: false, big: false },
    { suffix: 'Int8', width: 1, signed: true, big: false },
    { suffix: 'UInt16', width: 2, signed: false, big: false },
    { suffix: 'Int16', width: 2, signed: true, big: false },
    { suffix: 'UInt32', width: 4, signed: false, big: false },
    { suffix: 'Int32', width: 4, signed: true, big: false },
    { suffix: 'Float', width: 4, signed: true, big: false },
    { suffix: 'Double', width: 8, signed: true, big: false },
    { suffix: 'BigUInt64', width: 8, signed: false, big: true },
    { suffix: 'BigInt64', width: 8, signed: true, big: true },
];

for (let formatIndex = 0; formatIndex < numberFormats.length; formatIndex++) {
    const { suffix, width, signed, big } = numberFormats[formatIndex];

    for (let order = 0; order < 2; order++) {
        const little = order === 0;

        if (width === 1 && !little) continue;

        let endian = '';

        if (width !== 1) endian = little ? 'LE' : 'BE';

        const float = suffix === 'Float' || suffix === 'Double';
        const dataType = dataViewType(suffix, width, signed, big);
        const getter = DataViewMethods[`get${dataType}`];
        const setter = DataViewMethods[`set${dataType}`];
        const read = function (offset = 0) {
            return getter(dataView(this, offset, width), 0, little);
        };

        const write = function (value, offset = 0) {
            if (big) {
                if (typeof value !== 'bigint') throw new TypeError('Value must be a bigint');

                const bits = BigInt(width * 8);
                const bound = 1n << (signed ? bits - 1n : bits);

                if (value < (signed ? -bound : 0n) || value >= bound)
                    throw new RangeError('Value is out of range');
            } else {
                value = +value;

                if (
                    !float &&
                    (value < (signed ? -(2 ** (width * 8 - 1)) : 0) ||
                        value > (signed ? 2 ** (width * 8 - 1) - 1 : 2 ** (width * 8) - 1))
                )
                    throw new RangeError('Value is out of range');
            }
            setter(dataView(this, offset, width), 0, value, little);

            return offset + width;
        };

        defineMethod(`read${suffix}${endian}`, read);
        defineMethod(`write${suffix}${endian}`, write);

        if (suffix[0] === 'U' || suffix === 'BigUInt64') {
            const alias = primordials.StringPrototypeReplace(suffix, 'UInt', 'Uint');

            defineMethod(`read${alias}${endian}`, read);
            defineMethod(`write${alias}${endian}`, write);
        }
    }
}

for (let sign = 0; sign < 2; sign++) {
    const signed = sign === 0;

    for (let order = 0; order < 2; order++) {
        const little = order === 0;
        const suffix = `${signed ? 'Int' : 'UInt'}${little ? 'LE' : 'BE'}`;
        const read = function (offset, byteLength) {
            integer(byteLength, 'byteLength', 6, 1);
            integer(offset, 'offset', lengthOf(this) - byteLength);

            let result = 0;

            for (let i = 0; i < byteLength; i++)
                result = result * 256 + this[offset + (little ? byteLength - 1 - i : i)];

            if (signed && result >= 2 ** (byteLength * 8 - 1)) result -= 2 ** (byteLength * 8);

            return result;
        };

        const write = function (value, offset, byteLength) {
            integer(byteLength, 'byteLength', 6, 1);
            integer(offset, 'offset', lengthOf(this) - byteLength);
            value = +value;

            const bound = 2 ** (byteLength * 8 - (signed ? 1 : 0));

            if (value < (signed ? -bound : 0) || value >= bound)
                throw new RangeError('Value is out of range');
            value = MathTrunc(value);

            if (value < 0) value += 2 ** (byteLength * 8);

            for (let i = 0; i < byteLength; i++) {
                this[offset + (little ? i : byteLength - 1 - i)] = value % 256;
                value = MathTrunc(value / 256);
            }

            return offset + byteLength;
        };

        defineMethod(`read${suffix}`, read);
        defineMethod(`write${suffix}`, write);

        if (!signed) {
            defineMethod(`readUint${little ? 'LE' : 'BE'}`, read);
            defineMethod(`writeUint${little ? 'LE' : 'BE'}`, write);
        }
    }
}

ObjectDefineProperty(Buffer.prototype, 'parent', {
    get() {
        if (FunctionPrototypeSymbolHasInstance(Buffer, this)) return TypedArrayBuffer(this);
    },
    configurable: true,
    enumerable: true,
});
ObjectDefineProperty(Buffer.prototype, 'offset', {
    get() {
        if (FunctionPrototypeSymbolHasInstance(Buffer, this)) return TypedArrayByteOffset(this);
    },
    configurable: true,
    enumerable: true,
});
export { atob, btoa, Blob, File };
const bufferModule = {
    Buffer,
    SlowBuffer,
    Blob,
    File,
    atob,
    btoa,
    constants,
    kMaxLength,
    kStringMaxLength,
    INSPECT_MAX_BYTES,
    isUtf8,
    isAscii,
};

export default bufferModule;

// Trusted filesystem wrappers reuse these identities even if public methods change.
const bufferAlloc = Buffer.alloc;
export const bufferAllocUnsafe = Buffer.allocUnsafe;
const bufferCompare = Buffer.compare;
export const bufferFrom = Buffer.from;
export const bufferToString = methods.toString;
export const bufferSlice = methods.slice;
export const bufferConcat = Buffer.concat;
export const fromBytes = wrap;

export function isUtf8(input) {
    return validateBytes(nativeBytes(input), true);
}

export function isAscii(input) {
    return validateBytes(nativeBytes(input), false);
}
