// The WebIDL DOMException and QuotaExceededError interfaces:
// https://webidl.spec.whatwg.org/#idl-DOMException
//
// LibJS leaves these interfaces to the embedder. This module evaluates during bootstrap,
// before user code, so it reads intrinsics directly. It cannot use the primordials module,
// which captures these constructors.
import { registerDomException } from 'tuki:core/ops';

const NativeError = Error;
const NativeTypeError = TypeError;
const NativeRangeError = RangeError;
const numberIsFinite = Number.isFinite;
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
    InUseAttributeError: 10,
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
    // QuotaExceededError instances also hold these, which may be null.
    quota?: number | null;
    requested?: number | null;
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

// https://webidl.spec.whatwg.org/#quotaexceedederror

// Web IDL `double`. Core cannot depend on the webidl extension, so this module converts
// the options itself. Unary plus is ToNumber, which throws for BigInt and Symbol values.
function toDouble(value: unknown, member: string): number {
    const number = +(value as number);

    if (!numberIsFinite(number)) {
        throw new NativeTypeError(`QuotaExceededErrorOptions.${member} is not a finite number`);
    }

    return number;
}

class QuotaExceededError extends DOMException {
    constructor(message: unknown = '', options: unknown = undefined) {
        // Arguments are converted in order before the constructor steps run. The options
        // dictionary reads its members in lexicographic order.
        const text = `${message}`;
        let quota: number | null = null;
        let requested: number | null = null;

        if (options !== undefined && options !== null) {
            if (typeof options !== 'object' && typeof options !== 'function') {
                throw new NativeTypeError('QuotaExceededErrorOptions must be an object');
            }

            const quotaValue = options['quota'];

            if (quotaValue !== undefined) {
                quota = toDouble(quotaValue, 'quota');
            }

            const requestedValue = options['requested'];

            if (requestedValue !== undefined) {
                requested = toDouble(requestedValue, 'requested');
            }
        }

        if (quota !== null && quota < 0) {
            throw new NativeRangeError('QuotaExceededError quota must not be negative');
        }

        if (requested !== null && requested < 0) {
            throw new NativeRangeError('QuotaExceededError requested must not be negative');
        }

        if (quota !== null && requested !== null && requested < quota) {
            throw new NativeRangeError('QuotaExceededError requested must not be less than quota');
        }

        super(text, 'QuotaExceededError');

        const value: Fields = reflectApply(weakMapGet, fields, [this]);

        value.quota = quota;
        value.requested = requested;
    }
}

// Only QuotaExceededError instances have the quota members in their fields.
function quotaFieldsOf(value: unknown, member: string): Fields {
    const slots =
        value !== null && typeof value === 'object'
            ? reflectApply(weakMapGet, fields, [value])
            : undefined;

    if (slots === undefined || slots.quota === undefined) {
        throw new NativeTypeError(
            `QuotaExceededError.prototype.${member} called on an incompatible receiver`,
        );
    }

    return slots;
}

for (const member of ['quota', 'requested'] as const) {
    const getter = {
        get [member]() {
            return quotaFieldsOf(this, member)[member];
        },
    };
    const descriptor = Object.getOwnPropertyDescriptor(getter, member)!;

    defineProperty(QuotaExceededError.prototype, member, {
        get: descriptor.get,
        enumerable: true,
        configurable: true,
    });
}

defineProperty(QuotaExceededError.prototype, Symbol.toStringTag, {
    value: 'QuotaExceededError',
    writable: false,
    enumerable: false,
    configurable: true,
});

// Structured serialization reads the fields natively and creates instances with the
// constructors, so cloning never calls getters that user code can replace.
registerDomException(DOMException, QuotaExceededError, fields);

// Callers use the interfaces through the standard DOM declarations, which describe the
// members defined above.
const exportedDOMException = DOMException as unknown as typeof globalThis.DOMException;
const exportedQuotaExceededError = QuotaExceededError as unknown as new (
    message?: string,
    options?: { quota?: number; requested?: number },
) => globalThis.DOMException & { readonly quota: number | null; readonly requested: number | null };

export { exportedDOMException as DOMException, exportedQuotaExceededError as QuotaExceededError };
