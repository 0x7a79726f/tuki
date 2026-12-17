import { DOMException, QuotaExceededError } from 'tuki:core/dom-exception';
import { uncurryThis as nativeUncurryThis } from 'tuki:core/ops';

// Calls the method with the first argument as `this`, like
// `Function.prototype.call.bind(method)`. A native function calls the method directly,
// which in LibJS costs much less than a bound function calling `call`.
const uncurryThis: (method: any) => any = nativeUncurryThis;

const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const promiseWithResolvers: typeof Promise.withResolvers = Promise.withResolvers.bind(Promise);
const symbolIterator: typeof Symbol.iterator = Symbol.iterator;

const uncurryGetter = (prototype, name) =>
    uncurryThis(getOwnPropertyDescriptor(prototype, name).get);

const MapIteratorPrototype = Object.getPrototypeOf(new Map().entries());
const SetIteratorPrototype = Object.getPrototypeOf(new Set().values());

const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);

const AsyncIteratorPrototype = Object.getPrototypeOf(
    Object.getPrototypeOf(async function* () {}).prototype,
);

// Constructors by the name that `TypedArrayTag` returns, for algorithms that create a view
// of the same type as another without reading its mutable `constructor` property.
const TypedArrayConstructors = Object.freeze({
    __proto__: null,
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    ...(globalThis.Float16Array ? { Float16Array: globalThis.Float16Array } : {}),
    Float32Array,
    Float64Array,
    BigInt64Array,
    BigUint64Array,
});

const DataViewMethods = Object.create(null);

for (const name of Object.getOwnPropertyNames(DataView.prototype)) {
    if (name.startsWith('get') || name.startsWith('set')) {
        DataViewMethods[name] = uncurryThis(DataView.prototype[name]);
    }
}
Object.freeze(DataViewMethods);

const primordials = Object.freeze({
    __proto__: null,

    // Constructors
    Array,
    AggregateError,
    Function,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    TypeError,
    RangeError,
    Map,
    Set,
    WeakMap,
    WeakSet,
    WeakRef,
    FinalizationRegistry: globalThis.FinalizationRegistry,
    FinalizationRegistryPrototypeRegister: globalThis.FinalizationRegistry
        ? uncurryThis(FinalizationRegistry.prototype.register)
        : undefined,
    Date,
    RegExp,
    Uint8Array,
    Int8Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    URIError,
    SyntaxError,
    DataView,
    BigInt,
    Symbol,
    Proxy,
    DOMException,
    QuotaExceededError,
    Uint8ArrayPrototype: Uint8Array.prototype,
    AsyncIteratorPrototype,
    TypedArrayConstructors,
    TypedArray: TypedArrayPrototype.constructor,
    ArrayBufferIsView: ArrayBuffer.isView,
    ArrayBufferByteLength: uncurryGetter(ArrayBuffer.prototype, 'byteLength'),
    ArrayBufferDetached: uncurryGetter(ArrayBuffer.prototype, 'detached'),
    ArrayBufferResizable: uncurryGetter(ArrayBuffer.prototype, 'resizable'),
    ArrayBufferPrototypeSlice: uncurryThis(ArrayBuffer.prototype.slice),
    ArrayBufferPrototypeTransfer: uncurryThis(ArrayBuffer.prototype.transfer),
    SharedArrayBufferByteLength: globalThis.SharedArrayBuffer
        ? uncurryGetter(SharedArrayBuffer.prototype, 'byteLength')
        : undefined,
    SharedArrayBufferGrowable: globalThis.SharedArrayBuffer
        ? uncurryGetter(SharedArrayBuffer.prototype, 'growable')
        : undefined,
    TypedArrayBuffer: uncurryGetter(TypedArrayPrototype, 'buffer'),
    TypedArrayByteOffset: uncurryGetter(TypedArrayPrototype, 'byteOffset'),
    TypedArrayByteLength: uncurryGetter(TypedArrayPrototype, 'byteLength'),
    TypedArrayLength: uncurryGetter(TypedArrayPrototype, 'length'),
    TypedArrayTag: uncurryGetter(TypedArrayPrototype, Symbol.toStringTag),
    TypedArraySet: uncurryThis(TypedArrayPrototype.set),
    TypedArraySubarray: uncurryThis(TypedArrayPrototype.subarray),
    TypedArrayFill: uncurryThis(TypedArrayPrototype.fill),
    DataViewBuffer: uncurryGetter(DataView.prototype, 'buffer'),
    DataViewByteOffset: uncurryGetter(DataView.prototype, 'byteOffset'),
    DataViewByteLength: uncurryGetter(DataView.prototype, 'byteLength'),
    DataViewMethods,
    StringFromCharCode: String.fromCharCode,
    StringFromCodePoint: String.fromCodePoint,
    StringPrototypeToLowerCase: uncurryThis(String.prototype.toLowerCase),
    StringPrototypeTrimEnd: uncurryThis(String.prototype.trimEnd),
    StringPrototypeToUpperCase: uncurryThis(String.prototype.toUpperCase),
    StringPrototypeToWellFormed: uncurryThis(String.prototype.toWellFormed),
    SymbolFor: Symbol.for,
    SymbolIterator: symbolIterator,
    SymbolAsyncDispose: Symbol.asyncDispose,
    SymbolAsyncIterator: Symbol.asyncIterator,
    SymbolDispose: Symbol.dispose,
    SymbolToPrimitive: Symbol.toPrimitive,
    SymbolToStringTag: Symbol.toStringTag,
    SymbolSpecies: Symbol.species,
    SymbolHasInstance: Symbol.hasInstance,

    // Array
    ArrayIsArray: Array.isArray,
    ArrayPrototypeAt: uncurryThis(Array.prototype.at),
    ArrayPrototypeMap: uncurryThis(Array.prototype.map),
    ArrayPrototypeForEach: uncurryThis(Array.prototype.forEach),
    ArrayPrototypeJoin: uncurryThis(Array.prototype.join),
    ArrayPrototypePush: uncurryThis(Array.prototype.push),
    ArrayPrototypePop: uncurryThis(Array.prototype.pop),
    ArrayPrototypeSome: uncurryThis(Array.prototype.some),
    ArrayPrototypeSlice: uncurryThis(Array.prototype.slice),
    ArrayPrototypeFilter: uncurryThis(Array.prototype.filter),
    ArrayPrototypeIncludes: uncurryThis(Array.prototype.includes),
    ArrayPrototypeIndexOf: uncurryThis(Array.prototype.indexOf),
    ArrayPrototypeSplice: uncurryThis(Array.prototype.splice),
    ArrayPrototypeUnshift: uncurryThis(Array.prototype.unshift),
    ArrayPrototypeShift: uncurryThis(Array.prototype.shift),
    ArrayPrototypeSort: uncurryThis(Array.prototype.sort),

    // Object
    ObjectIs: Object.is,
    ObjectAssign: Object.assign,
    ObjectKeys: Object.keys,
    ObjectHasOwn: Object.hasOwn,
    ObjectEntries: Object.entries,
    ObjectValues: Object.values,
    ObjectCreate: Object.create,
    ObjectSetPrototypeOf: Object.setPrototypeOf,
    ObjectFreeze: Object.freeze,
    ObjectIsExtensible: Object.isExtensible,
    ObjectDefineProperty: Object.defineProperty,
    ObjectDefineProperties: Object.defineProperties,
    ObjectGetPrototypeOf: Object.getPrototypeOf,
    ObjectGetOwnPropertyDescriptor: getOwnPropertyDescriptor,
    ObjectGetOwnPropertyDescriptors: Object.getOwnPropertyDescriptors,
    ObjectGetOwnPropertySymbols: Object.getOwnPropertySymbols,
    ObjectPrototypePropertyIsEnumerable: uncurryThis(Object.prototype.propertyIsEnumerable),
    ObjectPrototypeToString: uncurryThis(Object.prototype.toString),
    ObjectSeal: Object.seal,
    ObjectGetOwnPropertyNames: Object.getOwnPropertyNames,
    ObjectPrototypeHasOwnProperty: uncurryThis(Object.prototype.hasOwnProperty),

    // String
    StringPrototypeReplace: uncurryThis(String.prototype.replace),
    StringPrototypeReplaceAll: uncurryThis(String.prototype.replaceAll),
    StringPrototypeAt: uncurryThis(String.prototype.at),
    StringPrototypeSlice: uncurryThis(String.prototype.slice),
    StringPrototypeSplit: uncurryThis(String.prototype.split),
    StringPrototypeRepeat: uncurryThis(String.prototype.repeat),
    StringPrototypeIncludes: uncurryThis(String.prototype.includes),
    StringPrototypeStartsWith: uncurryThis(String.prototype.startsWith),
    StringPrototypeEndsWith: uncurryThis(String.prototype.endsWith),
    StringPrototypeLastIndexOf: uncurryThis(String.prototype.lastIndexOf),
    StringPrototypeCharAt: uncurryThis(String.prototype.charAt),
    StringPrototypeCharCodeAt: uncurryThis(String.prototype.charCodeAt),
    StringPrototypeIndexOf: uncurryThis(String.prototype.indexOf),
    StringPrototypeCodePointAt: uncurryThis(String.prototype.codePointAt),
    StringPrototypeNormalize: uncurryThis(String.prototype.normalize),
    StringPrototypePadEnd: uncurryThis(String.prototype.padEnd),
    StringPrototypePadStart: uncurryThis(String.prototype.padStart),
    StringPrototypeTrim: uncurryThis(String.prototype.trim),

    // Function
    FunctionPrototypeBind: uncurryThis(Function.prototype.bind),
    FunctionPrototypeCall: uncurryThis(Function.prototype.call),
    FunctionPrototypeToString: uncurryThis(Function.prototype.toString),
    FunctionPrototypeSymbolHasInstance: uncurryThis(Function.prototype[Symbol.hasInstance]),

    // Error
    ErrorIsError: Error.isError,
    ErrorPrototypeToString: uncurryThis(Error.prototype.toString),

    BooleanPrototypeValueOf: uncurryThis(Boolean.prototype.valueOf),
    NumberPrototypeValueOf: uncurryThis(Number.prototype.valueOf),
    StringPrototypeValueOf: uncurryThis(String.prototype.valueOf),
    BigIntPrototypeToString: uncurryThis(BigInt.prototype.toString),
    BigIntPrototypeValueOf: uncurryThis(BigInt.prototype.valueOf),
    SymbolPrototypeValueOf: uncurryThis(Symbol.prototype.valueOf),
    SymbolPrototypeToString: uncurryThis(Symbol.prototype.toString),
    WeakSetPrototypeHas: uncurryThis(WeakSet.prototype.has),
    RegExpSource: uncurryGetter(RegExp.prototype, 'source'),

    // Date
    DateNow: Date.now,
    DatePrototypeGetTime: uncurryThis(Date.prototype.getTime),
    DatePrototypeToISOString: uncurryThis(Date.prototype.toISOString),
    DatePrototypeToString: uncurryThis(Date.prototype.toString),
    DatePrototypeToUTCString: uncurryThis(Date.prototype.toUTCString),

    // RegExp
    RegExpPrototypeToString: uncurryThis(RegExp.prototype.toString),
    RegExpPrototypeExec: uncurryThis(RegExp.prototype.exec),
    RegExpPrototypeSymbolReplace: uncurryThis(RegExp.prototype[Symbol.replace]),
    RegExpPrototypeSymbolSplit: uncurryThis(RegExp.prototype[Symbol.split]),

    // Map
    MapPrototypeClear: uncurryThis(Map.prototype.clear),
    MapPrototypeGet: uncurryThis(Map.prototype.get),
    MapPrototypeSet: uncurryThis(Map.prototype.set),
    MapPrototypeHas: uncurryThis(Map.prototype.has),
    MapPrototypeDelete: uncurryThis(Map.prototype.delete),
    MapPrototypeEntries: uncurryThis(Map.prototype.entries),
    MapPrototypeForEach: uncurryThis(Map.prototype.forEach),
    MapPrototypeGetSize: uncurryGetter(Map.prototype, 'size'),
    MapIteratorPrototypeNext: uncurryThis(MapIteratorPrototype.next),

    // Set
    SetPrototypeAdd: uncurryThis(Set.prototype.add),
    SetPrototypeClear: uncurryThis(Set.prototype.clear),
    SetPrototypeHas: uncurryThis(Set.prototype.has),
    SetPrototypeDelete: uncurryThis(Set.prototype.delete),
    SetPrototypeValues: uncurryThis(Set.prototype.values),
    SetPrototypeGetSize: uncurryGetter(Set.prototype, 'size'),
    SetIteratorPrototypeNext: uncurryThis(SetIteratorPrototype.next),

    // WeakMap
    WeakMapPrototypeGet: uncurryThis(WeakMap.prototype.get),
    WeakMapPrototypeSet: uncurryThis(WeakMap.prototype.set),
    WeakMapPrototypeHas: uncurryThis(WeakMap.prototype.has),
    WeakMapPrototypeDelete: uncurryThis(WeakMap.prototype.delete),

    // WeakRef
    WeakRefPrototypeDeref: uncurryThis(WeakRef.prototype.deref),

    // Promise
    PromiseResolve: Promise.resolve.bind(Promise),
    PromiseReject: Promise.reject.bind(Promise),
    PromiseWithResolvers: promiseWithResolvers,
    PromisePrototypeThen: uncurryThis(Promise.prototype.then),

    // Miscellaneous
    ReflectApply: Reflect.apply,
    ReflectConstruct: Reflect.construct,
    ReflectOwnKeys: Reflect.ownKeys,
    ReflectDefineProperty: Reflect.defineProperty,
    ReflectDeleteProperty: Reflect.deleteProperty,
    ReflectGet: Reflect.get,
    ReflectGetOwnPropertyDescriptor: Reflect.getOwnPropertyDescriptor,
    ReflectHas: Reflect.has,
    DecodeURIComponent: decodeURIComponent,
    EncodeURIComponent: encodeURIComponent,
    JSONStringify: JSON.stringify,
    JSONParse: JSON.parse,
    MathAbs: Math.abs,
    MathCeil: Math.ceil,
    MathFloor: Math.floor,
    MathFround: Math.fround,
    MathClz32: Math.clz32,
    MathImul: Math.imul,
    MathMin: Math.min,
    MathRandom: Math.random,
    MathMax: Math.max,
    MathRound: Math.round,
    MathSqrt: Math.sqrt,
    MathTrunc: Math.trunc,
    NumberIsFinite: Number.isFinite,
    NumberIsInteger: Number.isInteger,
    NumberIsSafeInteger: Number.isSafeInteger,
    NumberIsNaN: Number.isNaN,
    NumberParseFloat: Number.parseFloat,
    NumberParseInt: Number.parseInt,
    NumberPrototypeToFixed: uncurryThis(Number.prototype.toFixed),
    NumberPrototypeToString: uncurryThis(Number.prototype.toString),
    BigIntAsIntN: BigInt.asIntN,
    BigIntAsUintN: BigInt.asUintN,
} as const);

export { uncurryThis, uncurryGetter, primordials };
