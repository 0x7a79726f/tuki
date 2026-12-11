// The WebIDL DOMException interface: https://webidl.spec.whatwg.org/#idl-DOMException
//
// LibJS leaves this interface to the embedder. This module evaluates
// during bootstrap, before user code, so it reads intrinsics directly. It cannot use the
// primordials module, which captures this constructor.

const NativeError = Error;
const NativeTypeError = TypeError;
const defineProperty = Object.defineProperty;
const setPrototypeOf = Object.setPrototypeOf;
const WeakMapConstructor = WeakMap;
const weakMapGet = WeakMap.prototype.get;
const weakMapHas = WeakMap.prototype.has;
const weakMapSet = WeakMap.prototype.set;
const reflectApply = Reflect.apply;
const reflectConstruct = Reflect.construct;

// Names with a legacy code, from the error names table.
const legacyCodes: Record<string, number> = {
    __proto__: null,
    IndexSizeError: 1,
    HierarchyRequestError: 3,
    WrongDocumentError: 4,
    InvalidCharacterError: 5,
    NoModificationAllowedError: 7,
    NotFoundError: 8,
    NotSupportedError: 9,
    InvalidStateError: 11,
    SyntaxError: 12,
    InvalidModificationError: 13,
    NamespaceError: 14,
    InvalidAccessError: 15,
    TypeMismatchError: 17,
    SecurityError: 18,
    NetworkError: 19,
    AbortError: 20,
    URLMismatchError: 21,
    QuotaExceededError: 22,
    TimeoutError: 23,
    InvalidNodeTypeError: 24,
    DataCloneError: 25,
} as Record<string, number>;

const constants: [string, number][] = [
    ['INDEX_SIZE_ERR', 1],
    ['DOMSTRING_SIZE_ERR', 2],
    ['HIERARCHY_REQUEST_ERR', 3],
    ['WRONG_DOCUMENT_ERR', 4],
    ['INVALID_CHARACTER_ERR', 5],
    ['NO_DATA_ALLOWED_ERR', 6],
    ['NO_MODIFICATION_ALLOWED_ERR', 7],
    ['NOT_FOUND_ERR', 8],
    ['NOT_SUPPORTED_ERR', 9],
    ['INUSE_ATTRIBUTE_ERR', 10],
    ['INVALID_STATE_ERR', 11],
    ['SYNTAX_ERR', 12],
    ['INVALID_MODIFICATION_ERR', 13],
    ['NAMESPACE_ERR', 14],
    ['INVALID_ACCESS_ERR', 15],
    ['VALIDATION_ERR', 16],
    ['TYPE_MISMATCH_ERR', 17],
    ['SECURITY_ERR', 18],
    ['NETWORK_ERR', 19],
    ['ABORT_ERR', 20],
    ['URL_MISMATCH_ERR', 21],
    ['QUOTA_EXCEEDED_ERR', 22],
    ['TIMEOUT_ERR', 23],
    ['INVALID_NODE_TYPE_ERR', 24],
    ['DATA_CLONE_ERR', 25],
];

interface Fields {
    name: string;
    message: string;
}

const fields = new WeakMapConstructor<object, Fields>();

function fieldsOf(value: unknown, member: string): Fields {
    if (value === null || typeof value !== 'object' || !reflectApply(weakMapHas, fields, [value])) {
        throw new NativeTypeError(
            `DOMException.prototype.${member} called on an incompatible receiver`,
        );
    }

    return reflectApply(weakMapGet, fields, [value]);
}

// Like V8's, instances are created by %Error% so that they have [[ErrorData]], a stack,
// and pass Error.isError(), while the interface object inherits from
// %Function.prototype% as WebIDL requires.
class DOMException {
    constructor(message: unknown = '', name: unknown = 'Error') {
        // WebIDL converts both arguments with ToString, which rejects symbols.
        const value = { message: `${message}`, name: `${name}` };
        const self = reflectConstruct(NativeError, [], new.target);

        reflectApply(weakMapSet, fields, [self, value]);

        return self;
    }
}

const prototype = DOMException.prototype;

setPrototypeOf(prototype, NativeError.prototype);

for (const [member, read] of [
    ['name', (value: Fields) => value.name],
    ['message', (value: Fields) => value.message],
    ['code', (value: Fields) => legacyCodes[value.name] ?? 0],
] as const) {
    const getter = {
        get [member]() {
            return read(fieldsOf(this, member));
        },
    };
    const descriptor = Object.getOwnPropertyDescriptor(getter, member)!;

    defineProperty(prototype, member, {
        get: descriptor.get,
        enumerable: true,
        configurable: true,
    });
}

for (const [name, value] of constants) {
    const descriptor = { value, writable: false, enumerable: true, configurable: false };

    defineProperty(DOMException, name, descriptor);
    defineProperty(prototype, name, descriptor);
}

defineProperty(prototype, Symbol.toStringTag, {
    value: 'DOMException',
    writable: false,
    enumerable: false,
    configurable: true,
});

// Callers use the interface through the standard DOM declaration, which describes the
// members defined above.
const exported = DOMException as unknown as typeof globalThis.DOMException;

export { exported as DOMException };
