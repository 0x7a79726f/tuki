const { conversions } = webidl;

// Conversions run after user code, so they must not use mutable globals. Prototypes
// change before the globals that reach them are replaced.
Map.prototype.set = () => {
    throw new Error('mutated Map.prototype.set');
};
Math.fround = () => 0;
Math.trunc = () => 0;
Math.floor = () => 0;
Number.isFinite = () => false;
BigInt.asUintN = () => 0n;
Array.prototype.includes = () => false;
String.prototype.toWellFormed = () => 'mutated';
String.prototype.charCodeAt = () => 0;
Reflect.ownKeys = () => [];
Reflect.apply = () => {
    throw new Error('mutated Reflect.apply');
};
Object.defineProperty(ArrayBuffer.prototype, 'resizable', { get: () => true });
Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), 'buffer', {
    get: () => {
        throw new Error('mutated buffer getter');
    },
});

globalThis.String = () => 'mutated';
globalThis.Number = () => 99;
globalThis.Map = function () {
    throw new Error('mutated Map');
};

assert(conversions.toDOMString(12, 'v') === '12', 'DOMString');
assert(conversions.toUSVString('\ud800', 'v') === '\ufffd', 'USVString');
assert(conversions.toUnsignedLong(4.5, 'v', conversions.ENFORCE_RANGE) === 4, 'integer');
assert(conversions.toOctet(2.5, 'v', conversions.CLAMP) === 2, 'clamp');
assert(conversions.toUnsignedLongLong(-1, 'v') === 2 ** 64, 'long long');
assert(conversions.toFloat(1.1, 'v') === new Float32Array([1.1])[0], 'float');
assert(conversions.toEnum('a', ['a'], 'E', 'v') === 'a', 'enum');

let rejected = false;

try {
    conversions.toByteString('\u0100', 'v');
} catch (error) {
    rejected = error instanceof TypeError;
}

assert(rejected, 'ByteString');

const record = conversions.toRecord({ a: 1 }, conversions.toDOMString, conversions.toLong, 'v');

assert(record.size === 1, 'record');
assert(conversions.toSequence([1, 2], conversions.toLong, 'v').length === 2, 'sequence');

const view = new Uint8Array(new ArrayBuffer(2));

assert(conversions.toBufferSource(view, 'v') === view, 'BufferSource');
assert(conversions.bufferSourceView(view).length === 2, 'buffer view');
