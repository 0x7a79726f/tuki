const {
    ALLOW_RESIZABLE,
    ALLOW_SHARED,
    CLAMP,
    ENFORCE_RANGE,
    bufferSourceView,
    createDictionaryConverter,
    isBufferSource,
    nullable,
    toArrayBuffer,
    toArrayBufferView,
    toBoolean,
    toBufferSource,
    toByte,
    toByteString,
    toDOMString,
    toDouble,
    toEnum,
    toFloat,
    toLong,
    toLongLong,
    toObject,
    toOctet,
    toRecord,
    toSequence,
    toSharedArrayBuffer,
    toShort,
    toTypedArray,
    toUSVString,
    toUnrestrictedDouble,
    toUnrestrictedFloat,
    toUnsignedLong,
    toUnsignedLongLong,
    toUnsignedShort,
} = webidl.conversions;

function same(actual, expected, label) {
    if (!Object.is(actual, expected)) {
        throw new Error(`${label}: ${String(actual)} !== ${String(expected)}`);
    }
}

function list(actual, expected, label) {
    same(actual.join(), expected.join(), label);
}

function throwsType(operation, label) {
    try {
        operation();
    } catch (error) {
        if (!(error instanceof TypeError)) {
            throw new Error(`${label}: expected a TypeError, received ${error}`);
        }

        return error;
    }

    throw new Error(`${label}: expected an exception`);
}

// Integer types wrap around by default.
same(toOctet(256, 'v'), 0, 'octet wraps');
same(toOctet(-1, 'v'), 255, 'octet negative');
same(toOctet(-3.9, 'v'), 253, 'octet truncates before wrapping');
same(toByte(128, 'v'), -128, 'byte wraps');
same(toByte(-129, 'v'), 127, 'byte negative wraps');
same(toShort(32768, 'v'), -32768, 'short wraps');
same(toUnsignedShort(-1, 'v'), 65535, 'unsigned short negative');
same(toLong(2 ** 31, 'v'), -(2 ** 31), 'long wraps');
same(toLong(-3.9, 'v'), -3, 'long truncates');
same(toUnsignedLong(-1, 'v'), 4294967295, 'unsigned long negative');
same(toUnsignedLong(2 ** 32 + 5, 'v'), 5, 'unsigned long wraps');
same(toLongLong(2 ** 63, 'v'), -(2 ** 63), 'long long wraps');
same(toLongLong(-(2 ** 64) - 2 ** 12, 'v'), -(2 ** 12), 'long long negative wraps');
same(toUnsignedLongLong(-1, 'v'), 2 ** 64, 'unsigned long long rounds to a Number');
same(toUnsignedLongLong(2 ** 53 + 2, 'v'), 2 ** 53 + 2, 'unsigned long long keeps integers');

for (const value of [NaN, Infinity, -Infinity, -0, '', null, undefined]) {
    same(toLong(value, 'v'), 0, `long ${String(value)}`);
    same(toOctet(value, 'v'), 0, `octet ${String(value)}`);
    same(toUnsignedLongLong(value, 'v'), 0, `unsigned long long ${String(value)}`);
}

// [EnforceRange] truncates and rejects values outside the range.
same(toOctet(255.9, 'v', ENFORCE_RANGE), 255, 'enforced octet truncates');
same(toOctet(-0.5, 'v', ENFORCE_RANGE), 0, 'enforced octet returns +0');
same(toLongLong(2 ** 53 - 1, 'v', ENFORCE_RANGE), 2 ** 53 - 1, 'enforced long long maximum');
same(toLongLong(-(2 ** 53) + 1, 'v', ENFORCE_RANGE), -(2 ** 53) + 1, 'enforced minimum');
throwsType(() => toOctet(256, 'v', ENFORCE_RANGE), 'enforced octet maximum');
throwsType(() => toByte(-129, 'v', ENFORCE_RANGE), 'enforced byte minimum');
throwsType(() => toUnsignedLong(NaN, 'v', ENFORCE_RANGE), 'enforced NaN');
throwsType(() => toLong(Infinity, 'v', ENFORCE_RANGE), 'enforced infinity');
throwsType(() => toLongLong(2 ** 53, 'v', ENFORCE_RANGE), 'enforced long long range');
throwsType(() => toUnsignedLongLong(-1, 'v', ENFORCE_RANGE), 'enforced unsigned range');

// [Clamp] rounds ties to even.
same(toOctet(300, 'v', CLAMP), 255, 'clamped maximum');
same(toOctet(-5, 'v', CLAMP), 0, 'clamped minimum');
same(toOctet(0.5, 'v', CLAMP), 0, 'clamp rounds 0.5 down');
same(toOctet(1.5, 'v', CLAMP), 2, 'clamp rounds 1.5 up');
same(toOctet(2.5, 'v', CLAMP), 2, 'clamp rounds 2.5 down');
same(toOctet(2.6, 'v', CLAMP), 3, 'clamp rounds up');
same(toByte(-0.5, 'v', CLAMP), 0, 'clamp returns +0');
same(toByte(-2.5, 'v', CLAMP), -2, 'clamp rounds negative ties to even');
same(toByte(-Infinity, 'v', CLAMP), -128, 'clamped negative infinity');
same(toLong(NaN, 'v', CLAMP), 0, 'clamped NaN');
same(toLongLong(Infinity, 'v', CLAMP), 2 ** 53 - 1, 'clamped long long');

// ToNumber runs once and rejects BigInt and Symbol values.
let valueOfCalls = 0;

same(
    toLong(
        {
            valueOf() {
                valueOfCalls++;

                return 7;
            },
        },
        'v',
    ),
    7,
    'object conversion',
);
same(valueOfCalls, 1, 'valueOf calls');
throwsType(() => toLong(1n, 'v'), 'BigInt to long');
throwsType(() => toLong(Symbol(), 'v'), 'Symbol to long');
throwsType(() => toUnsignedLong(1n, 'v', CLAMP), 'BigInt to clamped long');

// Floating point types.
same(toDouble('1.5', 'v'), 1.5, 'double');
throwsType(() => toDouble(NaN, 'v'), 'double NaN');
throwsType(() => toDouble(-Infinity, 'v'), 'double infinity');
same(toUnrestrictedDouble(NaN), NaN, 'unrestricted double NaN');
same(toFloat(1.1, 'v'), Math.fround(1.1), 'float rounds');
same(toFloat(-0, 'v'), -0, 'float keeps -0');
throwsType(() => toFloat(1e40, 'v'), 'float overflow');
same(toUnrestrictedFloat(1e40), Infinity, 'unrestricted float overflow');
same(toUnrestrictedFloat(NaN), NaN, 'unrestricted float NaN');

// Strings.
same(toDOMString(null, 'v'), 'null', 'DOMString null');
same(toDOMString(null, 'v', true), '', 'LegacyNullToEmptyString');
same(toDOMString(undefined, 'v', true), 'undefined', 'LegacyNullToEmptyString undefined');
same(toDOMString({ toString: () => 'object' }, 'v'), 'object', 'DOMString object');
same(toDOMString('\ud800', 'v'), '\ud800', 'DOMString keeps lone surrogates');
throwsType(() => toDOMString(Symbol('s'), 'v'), 'DOMString symbol');
same(toByteString('\xff', 'v'), '\xff', 'ByteString latin1');
throwsType(() => toByteString('\u0100', 'v'), 'ByteString wide');
same(toUSVString('a\ud800b\udc00', 'v'), 'a\ufffdb\ufffd', 'USVString');
throwsType(() => toUSVString(Symbol(), 'v'), 'USVString symbol');

// Other primitive types.
same(toBoolean(''), false, 'boolean empty string');
same(toBoolean({}), true, 'boolean object');
throwsType(() => toObject(1, 'v'), 'object primitive');
same(typeof toObject(() => {}, 'v'), 'function', 'object function');

// Enumerations convert to a string first.
same(toEnum({ toString: () => 'b' }, ['a', 'b'], 'Letter', 'v'), 'b', 'enum');
throwsType(() => toEnum('c', ['a', 'b'], 'Letter', 'v'), 'enum value');
throwsType(() => toEnum(Symbol(), ['a'], 'Letter', 'v'), 'enum symbol');

// Nullable types.
const nullableLong = nullable(toLong);

same(nullableLong(null, 'v'), null, 'nullable null');
same(nullableLong(undefined, 'v'), null, 'nullable undefined');
same(nullableLong('5', 'v'), 5, 'nullable value');

// Sequences use the value's own iterator, read next once, and do not close the iterator.
list(toSequence([1, '2'], toLong, 'v'), [1, 2], 'sequence array');
list(toSequence(new Set(['a', 'b']), toDOMString, 'v'), ['a', 'b'], 'sequence set');
throwsType(() => toSequence('ab', toDOMString, 'v'), 'sequence string');
throwsType(() => toSequence({}, toDOMString, 'v'), 'sequence plain object');
throwsType(() => toSequence({ [Symbol.iterator]: 1 }, toDOMString, 'v'), 'sequence method');
throwsType(() => toSequence({ [Symbol.iterator]: () => 1 }, toDOMString, 'v'), 'iterator');

const sequenceLog = [];
let returnCalls = 0;
const iterable = {
    [Symbol.iterator]() {
        sequenceLog.push('iterator');

        let index = 0;

        return {
            get next() {
                sequenceLog.push('get next');

                return () => {
                    index++;

                    return index > 2 ? { done: true } : { done: 0, value: index };
                };
            },
            return() {
                returnCalls++;
            },
        };
    },
};

list(toSequence(iterable, toLong, 'v'), [1, 2], 'custom iterable');
list(sequenceLog, ['iterator', 'get next'], 'sequence reads next once');

const failing = {
    *[Symbol.iterator]() {
        try {
            yield 1;
            yield Symbol();
            yield 3;
        } finally {
            returnCalls++;
        }
    },
};

throwsType(() => toSequence(failing, toDOMString, 'v'), 'sequence item');
same(returnCalls, 0, 'sequence does not close iterators');

// Records read enumerable own properties in [[OwnPropertyKeys]] order.
const recordLog = [];
const recordTarget = { b: '1', a: '2', 1: '3' };

Object.defineProperty(recordTarget, 'hidden', { value: '4', enumerable: false });
Object.defineProperty(recordTarget, Symbol('hidden'), { value: '5', enumerable: false });

const recordProxy = new Proxy(recordTarget, {
    ownKeys(target) {
        recordLog.push('ownKeys');

        return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, key) {
        recordLog.push(`describe ${String(key)}`);

        return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get(target, key, receiver) {
        recordLog.push(`get ${String(key)}`);

        return Reflect.get(target, key, receiver);
    },
});
const record = toRecord(recordProxy, toDOMString, toLong, 'v');

same(record instanceof Map, true, 'record type');
list([...record.keys()], ['1', 'b', 'a'], 'record keys');
list([...record.values()], [3, 1, 2], 'record values');
list(
    recordLog,
    [
        'ownKeys',
        'describe 1',
        'get 1',
        'describe b',
        'get b',
        'describe a',
        'get a',
        'describe hidden',
        'describe Symbol(hidden)',
    ],
    'record operation order',
);
throwsType(() => toRecord(1, toDOMString, toLong, 'v'), 'record primitive');
throwsType(() => toRecord({ [Symbol()]: 1 }, toDOMString, toLong, 'v'), 'record symbol key');

const duplicateKeys = toRecord({ '\ud800': 1, '\udc00': 2 }, toUSVString, toLong, 'v');

same(duplicateKeys.size, 1, 'record keeps one converted key');
same(duplicateKeys.get('\ufffd'), 2, 'record keeps the last value');

// Dictionaries read inherited members first, then members in code unit order.
const base = createDictionaryConverter('Base', [
    { key: 'zeta', converter: toLong },
    { key: 'alpha', converter: toDOMString, required: true },
]);
const derived = createDictionaryConverter(
    'Derived',
    [
        { key: 'b', converter: toBoolean, defaultValue: false },
        { key: 'B', converter: nullableLong, defaultValue: null },
        { key: 'a', converter: toLong },
    ],
    base,
);
const dictionaryLog = [];
const dictionaryInput = new Proxy(
    { alpha: 'x', zeta: '4', a: '1', inherited: true },
    {
        get(target, key, receiver) {
            dictionaryLog.push(String(key));

            return Reflect.get(target, key, receiver);
        },
    },
);
const dictionary = derived(dictionaryInput, 'v');

list(dictionaryLog, ['alpha', 'zeta', 'B', 'a', 'b'], 'dictionary member order');
same(Object.getPrototypeOf(dictionary), null, 'dictionary prototype');
list(Object.keys(dictionary).sort(), ['B', 'a', 'alpha', 'b', 'zeta'], 'dictionary members');
same(dictionary.zeta, 4, 'dictionary converts members');
same(dictionary.b, false, 'dictionary default');
same(dictionary.B, null, 'dictionary null default');
same('inherited' in dictionary, false, 'dictionary ignores unknown members');

const inheritedValues = derived(Object.create({ alpha: 'from prototype' }), 'v');

same(inheritedValues.alpha, 'from prototype', 'dictionary reads inherited properties');
same('zeta' in inheritedValues, false, 'dictionary omits absent members');

const requiredError = throwsType(() => derived({ a: 1 }, 'v'), 'dictionary required');

same(requiredError.message, "Derived: the required member 'alpha' is missing", 'message');
throwsType(() => derived(undefined, 'v'), 'dictionary required with undefined');
throwsType(() => base(1, 'v'), 'dictionary primitive');
same(Object.getPrototypeOf(createDictionaryConverter('Empty', [])(null, 'v')), null, 'null');
throwsType(() => createDictionaryConverter('Bad', [], () => {}), 'dictionary parent');

// Buffer sources.
const buffer = new ArrayBuffer(4);
const view = new Uint8Array(buffer, 1, 2);
const dataView = new DataView(buffer, 2);
const shared = new SharedArrayBuffer(2);
const resizable = new ArrayBuffer(2, { maxByteLength: 4 });
const growable = new SharedArrayBuffer(2, { maxByteLength: 4 });

same(toBufferSource(buffer, 'v'), buffer, 'BufferSource ArrayBuffer');
same(toBufferSource(view, 'v'), view, 'BufferSource view');
same(toBufferSource(dataView, 'v'), dataView, 'BufferSource DataView');
throwsType(() => toBufferSource([1], 'v'), 'BufferSource array');
throwsType(() => toBufferSource(shared, 'v'), 'BufferSource shared');
throwsType(() => toBufferSource(new Uint8Array(shared), 'v'), 'BufferSource shared view');
throwsType(() => toBufferSource(resizable, 'v'), 'BufferSource resizable');
throwsType(() => toBufferSource(new Uint8Array(resizable), 'v'), 'BufferSource resizable view');
same(toBufferSource(shared, 'v', ALLOW_SHARED), shared, 'AllowSharedBufferSource');
throwsType(() => toBufferSource(growable, 'v', ALLOW_SHARED), 'growable shared');
same(toBufferSource(growable, 'v', ALLOW_SHARED | ALLOW_RESIZABLE), growable, 'growable');
same(toBufferSource(resizable, 'v', ALLOW_RESIZABLE), resizable, 'AllowResizable');
throwsType(() => toArrayBuffer(view, 'v'), 'ArrayBuffer view');
throwsType(() => toArrayBuffer(shared, 'v', ALLOW_SHARED), 'ArrayBuffer shared');
throwsType(() => toArrayBufferView(buffer, 'v'), 'ArrayBufferView buffer');
throwsType(() => toSharedArrayBuffer(buffer, 'v'), 'SharedArrayBuffer');
same(toSharedArrayBuffer(shared, 'v'), shared, 'SharedArrayBuffer accepted');

class Bytes extends Uint8Array {}

const subclass = new Bytes(1);

same(toTypedArray(subclass, 'Uint8Array', 'v'), subclass, 'typed array subclass');
throwsType(() => toTypedArray(new Int8Array(1), 'Uint8Array', 'v'), 'typed array type');
throwsType(() => toTypedArray(new Uint8Array(shared), 'Uint8Array', 'v'), 'typed array shared');
same(isBufferSource(shared), true, 'isBufferSource shared');
same(isBufferSource({}), false, 'isBufferSource object');

const bytes = bufferSourceView(view);

view[0] = 9;
same(bytes.length, 2, 'bufferSourceView length');
same(bytes[0], 9, 'bufferSourceView aliases the bytes');
same(bufferSourceView(dataView).byteOffset, 2, 'bufferSourceView DataView offset');
same(bufferSourceView(shared).length, 2, 'bufferSourceView shared');

const detached = new ArrayBuffer(8);
const detachedView = new Uint8Array(detached);

detached.transfer();
same(toBufferSource(detached, 'v'), detached, 'detached buffers convert');
same(bufferSourceView(detached).length, 0, 'detached buffer has no bytes');
same(bufferSourceView(detachedView).length, 0, 'detached view has no bytes');
