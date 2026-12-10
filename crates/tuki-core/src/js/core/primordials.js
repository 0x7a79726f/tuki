const uncurryThis = Function.prototype.bind.bind(
    Function.prototype.call
);

const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;

const uncurryGetter = (prototype, name) =>
    uncurryThis(getOwnPropertyDescriptor(prototype, name).get);

const MapIteratorPrototype = Object.getPrototypeOf(new Map().entries());
const SetIteratorPrototype = Object.getPrototypeOf(new Set().values());

const primordials = Object.freeze({
    __proto__: null,

    // Constructors
    Array,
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
    Date,
    RegExp,

    // Array
    ArrayIsArray: Array.isArray,
    ArrayPrototypeMap: uncurryThis(Array.prototype.map),
    ArrayPrototypeJoin: uncurryThis(Array.prototype.join),
    ArrayPrototypePush: uncurryThis(Array.prototype.push),
    ArrayPrototypeSlice: uncurryThis(Array.prototype.slice),
    ArrayPrototypeFilter: uncurryThis(Array.prototype.filter),

    // Object
    ObjectIs: Object.is,
    ObjectKeys: Object.keys,
    ObjectEntries: Object.entries,
    ObjectValues: Object.values,
    ObjectCreate: Object.create,
    ObjectFreeze: Object.freeze,
    ObjectDefineProperty: Object.defineProperty,
    ObjectGetPrototypeOf: Object.getPrototypeOf,
    ObjectGetOwnPropertyDescriptor: getOwnPropertyDescriptor,
    ObjectGetOwnPropertyDescriptors: Object.getOwnPropertyDescriptors,
    ObjectPrototypeHasOwnProperty: uncurryThis(
        Object.prototype.hasOwnProperty
    ),

    // String
    StringPrototypeReplace: uncurryThis(String.prototype.replace),
    StringPrototypeSlice: uncurryThis(String.prototype.slice),
    StringPrototypeRepeat: uncurryThis(String.prototype.repeat),
    StringPrototypeIncludes: uncurryThis(String.prototype.includes),
    StringPrototypeStartsWith: uncurryThis(String.prototype.startsWith),
    StringPrototypeCharCodeAt: uncurryThis(String.prototype.charCodeAt),

    // Function
    FunctionPrototypeSymbolHasInstance: uncurryThis(
        Function.prototype[Symbol.hasInstance]
    ),

    // Error
    ErrorIsError: Error.isError,
    ErrorPrototypeToString: uncurryThis(Error.prototype.toString),

    // Date
    DateNow: Date.now,
    DatePrototypeGetTime: uncurryThis(Date.prototype.getTime),
    DatePrototypeToISOString: uncurryThis(Date.prototype.toISOString),

    // RegExp
    RegExpPrototypeToString: uncurryThis(RegExp.prototype.toString),
    RegExpPrototypeExec: uncurryThis(RegExp.prototype.exec),

    // Map
    MapPrototypeGet: uncurryThis(Map.prototype.get),
    MapPrototypeSet: uncurryThis(Map.prototype.set),
    MapPrototypeHas: uncurryThis(Map.prototype.has),
    MapPrototypeDelete: uncurryThis(Map.prototype.delete),
    MapPrototypeEntries: uncurryThis(Map.prototype.entries),
    MapPrototypeGetSize: uncurryGetter(Map.prototype, 'size'),
    MapIteratorPrototypeNext: uncurryThis(MapIteratorPrototype.next),

    // Set
    SetPrototypeAdd: uncurryThis(Set.prototype.add),
    SetPrototypeHas: uncurryThis(Set.prototype.has),
    SetPrototypeDelete: uncurryThis(Set.prototype.delete),
    SetPrototypeValues: uncurryThis(Set.prototype.values),
    SetPrototypeGetSize: uncurryGetter(Set.prototype, 'size'),
    SetIteratorPrototypeNext: uncurryThis(SetIteratorPrototype.next),

    // Promise
    PromiseResolve: Promise.resolve.bind(Promise),
    PromiseReject: Promise.reject.bind(Promise),
    PromiseWithResolvers: Promise.withResolvers.bind(Promise),
    PromisePrototypeThen: uncurryThis(Promise.prototype.then),

    // Miscellaneous
    ReflectApply: Reflect.apply,
    ReflectOwnKeys: Reflect.ownKeys,
    JSONStringify: JSON.stringify,
    JSONParse: JSON.parse,
    MathMin: Math.min,
    MathMax: Math.max,
    NumberIsNaN: Number.isNaN,
});

export {
    uncurryThis,
    uncurryGetter,
    primordials,
}
