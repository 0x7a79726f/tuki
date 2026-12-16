// Headers from the Fetch Standard: https://fetch.spec.whatwg.org/#headers-class
//
// The header list stores lowercase names, because every observable operation compares or
// returns names in lowercase. Argument conversion loads the Web IDL conversions on first
// use, before reading any argument.
import { lazyModule } from 'tuki:core/lazy';
import { fetchMarkUncloneable as importedFetchMarkUncloneable } from 'tuki:fetch/ops';
import { primordials } from 'tuki:core/primordials';
import { isToken as importedIsToken } from 'tuki:webidl/mime';
export { isToken } from 'tuki:webidl/mime';
import {
    defineInterface,
    illegalInvocation,
    isObject as importedIsObject,
    requiredArguments as importedRequiredArguments,
} from 'tuki:webidl/interfaces';

// LibJS looks up an imported binding on every read. Module-local copies keep the imports
// that run for every request cheap.
const fetchMarkUncloneable = importedFetchMarkUncloneable;
const isObject = importedIsObject;
const requiredArguments = importedRequiredArguments;
const isToken = importedIsToken;

type Conversions = typeof import('tuki:webidl/conversions');

const {
    ArrayPrototypeSort,
    ObjectDefineProperty,
    ObjectGetPrototypeOf,
    ObjectPrototypePropertyIsEnumerable,
    ObjectSetPrototypeOf,
    ReflectApply,
    ReflectDeleteProperty,
    ReflectOwnKeys,
    RegExpPrototypeExec,
    StringPrototypeCharCodeAt,
    StringPrototypeSlice,
    StringPrototypeToLowerCase,
    SymbolIterator,
    SymbolToStringTag,
    TypeError,
} = primordials;

// Tuki follows Deno, Node.js, and Bun and does not filter forbidden request or response
// header names, so the "request" and "response" guards accept every header. The guards
// that remain observable are "immutable" and "request-no-cors".
export type Guard = 'immutable' | 'request' | 'request-no-cors' | 'response' | 'none';

export interface HeadersRecord {
    // Pairs of lowercase names and values, in insertion order.
    names: string[];
    values: string[];
    guard: Guard;
    // The sorted and combined list, which iteration reads on every step.
    sorted: string[] | null;
}

const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
const loadMime = lazyModule<typeof import('tuki:fetch/mime')>('tuki:fetch/mime');
let conversionsCache: Conversions | undefined;

export function conversions(): Conversions {
    // Each read from a module namespace resolves the export again. A plain object copy
    // keeps the frequent conversions cheap. The module exports no reassigned bindings.
    conversionsCache ??= { ...loadConversions() };

    return conversionsCache;
}

// Header strings are scanned with string indexing and RegExp exec. Both avoid an
// uncurried method call for each code unit. Indices below the length always read the
// string's own characters, so String.prototype cannot affect them.
function isHttpWhitespace(character: string): boolean {
    return character === '\t' || character === '\n' || character === '\r' || character === ' ';
}

// https://fetch.spec.whatwg.org/#concept-header-value-normalize
export function normalizeHeaderValue(value: string): string {
    let start = 0;
    let end = value.length;

    while (start < end && isHttpWhitespace(value[start])) {
        start++;
    }

    while (end > start && isHttpWhitespace(value[end - 1])) {
        end--;
    }

    return start === 0 && end === value.length ? value : StringPrototypeSlice(value, start, end);
}

const invalidHeaderValuePattern = /[\0\n\r]/;

// https://fetch.spec.whatwg.org/#header-value, for a value that is already normalized.
function isHeaderValue(value: string): boolean {
    return RegExpPrototypeExec(invalidHeaderValuePattern, value) === null;
}

function validateName(name: string): void {
    if (!isToken(name)) {
        throw new TypeError(`Invalid header name: "${name}"`);
    }
}

// Lowercase forms of header names that passed validation. Servers send the same few names on
// every response, so a name found here skips the token and ByteString checks and the
// lowercase conversion. The limit keeps arbitrary names from growing the table without bound.
const validatedNames = { __proto__: null } as Record<string, string>;
const maxValidatedNames = 512;
let validatedNameCount = 0;

/** Validates a header name and returns its lowercase form. */
function headerKey(name: string): string {
    const known = validatedNames[name];

    if (known !== undefined) {
        return known;
    }

    validateName(name);

    const key = StringPrototypeToLowerCase(name);

    if (validatedNameCount < maxValidatedNames) {
        validatedNames[name] = key;
        validatedNameCount++;
    }

    return key;
}

// https://fetch.spec.whatwg.org/#headers-validate, for a name that is already valid.
function validateValue(record: HeadersRecord, name: string, value: string): void {
    if (!isHeaderValue(value)) {
        throw new TypeError(`Invalid header value for "${name}"`);
    }

    if (record.guard === 'immutable') {
        throw new TypeError('Headers are immutable');
    }
}

// https://fetch.spec.whatwg.org/#headers-validate
function validate(record: HeadersRecord, name: string, value: string): void {
    validateName(name);
    validateValue(record, name, value);
}

// https://fetch.spec.whatwg.org/#cors-unsafe-request-header-byte
function hasCorsUnsafeByte(value: string): boolean {
    for (let index = 0; index < value.length; index++) {
        const code = StringPrototypeCharCodeAt(value, index);

        if (code < 0x20 && code !== 0x09) {
            return true;
        }

        switch (code) {
            case 0x22: // "
            case 0x28: // (
            case 0x29: // )
            case 0x3a: // :
            case 0x3c: // <
            case 0x3e: // >
            case 0x3f: // ?
            case 0x40: // @
            case 0x5b: // [
            case 0x5c: // \
            case 0x5d: // ]
            case 0x7b: // {
            case 0x7d: // }
            case 0x7f:
                return true;
        }
    }

    return false;
}

function isLanguageValue(value: string): boolean {
    for (let index = 0; index < value.length; index++) {
        const code = StringPrototypeCharCodeAt(value, index);
        const alphanumeric =
            (code >= 0x30 && code <= 0x39) ||
            (code >= 0x41 && code <= 0x5a) ||
            (code >= 0x61 && code <= 0x7a);

        if (!alphanumeric && !isLanguageSymbol(code)) {
            return false;
        }
    }

    return true;
}

function isLanguageSymbol(code: number): boolean {
    // Space, *, ",", -, ., ;, and =.
    return (
        code === 0x20 ||
        code === 0x2a ||
        code === 0x2c ||
        code === 0x2d ||
        code === 0x2e ||
        code === 0x3b ||
        code === 0x3d
    );
}

// https://fetch.spec.whatwg.org/#no-cors-safelisted-request-header
function isNoCorsSafelisted(name: string, value: string): boolean {
    if (value.length > 128) {
        return false;
    }

    switch (name) {
        case 'accept':
            return !hasCorsUnsafeByte(value);
        case 'accept-language':
        case 'content-language':
            return isLanguageValue(value);
        case 'content-type': {
            if (hasCorsUnsafeByte(value)) {
                return false;
            }

            const mimeType = loadMime().parseMimeType(value);
            const essence = mimeType === null ? null : `${mimeType.type}/${mimeType.subtype}`;

            return (
                essence === 'application/x-www-form-urlencoded' ||
                essence === 'multipart/form-data' ||
                essence === 'text/plain'
            );
        }
        default:
            return false;
    }
}

function isNoCorsSafelistedName(name: string): boolean {
    return (
        name === 'accept' ||
        name === 'accept-language' ||
        name === 'content-language' ||
        name === 'content-type'
    );
}

function removeAll(record: HeadersRecord, name: string): void {
    const names = record.names;
    const values = record.values;
    let write = 0;

    for (let read = 0; read < names.length; read++) {
        if (names[read] !== name) {
            names[write] = names[read];
            values[write] = values[read];
            write++;
        }
    }

    names.length = write;
    values.length = write;
    record.sorted = null;
}

// https://fetch.spec.whatwg.org/#concept-header-list-get
export function getHeader(record: HeadersRecord, name: string): string | null {
    let combined: string | null = null;

    for (let index = 0; index < record.names.length; index++) {
        if (record.names[index] === name) {
            combined =
                combined === null ? record.values[index] : `${combined}, ${record.values[index]}`;
        }
    }

    return combined;
}

export function hasHeader(record: HeadersRecord, name: string): boolean {
    for (let index = 0; index < record.names.length; index++) {
        if (record.names[index] === name) {
            return true;
        }
    }

    return false;
}

/** Append to the header list, without validation or guards. */
export function appendHeaderUnchecked(record: HeadersRecord, name: string, value: string): void {
    record.names[record.names.length] = name;
    record.values[record.values.length] = value;
    record.sorted = null;
}

// https://fetch.spec.whatwg.org/#concept-headers-append
export function appendHeader(record: HeadersRecord, name: string, value: string): void {
    const normalized = normalizeHeaderValue(value);
    const lowercase = headerKey(name);

    validateValue(record, name, normalized);

    if (record.guard === 'request-no-cors') {
        const current = getHeader(record, lowercase);
        const temporary = current === null ? normalized : `${current}, ${normalized}`;

        if (!isNoCorsSafelisted(lowercase, temporary)) {
            return;
        }
    }

    appendHeaderUnchecked(record, lowercase, normalized);

    if (record.guard === 'request-no-cors') {
        // https://fetch.spec.whatwg.org/#privileged-no-cors-request-header-name
        removeAll(record, 'range');
    }
}

/**
 * Fill headers from a converted HeadersInit: an array of [name, value] pairs.
 * https://fetch.spec.whatwg.org/#concept-headers-fill
 */
export function fillHeaders(record: HeadersRecord, pairs: string[][]): void {
    for (let index = 0; index < pairs.length; index++) {
        const pair = pairs[index];

        if (pair.length !== 2) {
            throw new TypeError('Each header pair must contain exactly two items');
        }

        appendHeader(record, pair[0], pair[1]);
    }
}

/**
 * Convert a HeadersInit, `(sequence<sequence<ByteString>> or record<ByteString,
 * ByteString>)`, to a list of pairs.
 */
export function toHeadersInit(value: unknown, context: string): string[][] {
    const convert = conversions();

    if (!isObject(value)) {
        throw new TypeError(`${context} is not of type '(sequence or record)'`);
    }

    const method = value[SymbolIterator];

    if (method !== undefined && method !== null) {
        // The union conversion reads @@iterator once and uses that method.
        const iterable = {
            [SymbolIterator]() {
                return ReflectApply(method, value, []);
            },
        };

        return convert.toSequence(
            iterable,
            (pair, pairContext) => convert.toSequence(pair, convert.toByteString, pairContext),
            context,
        );
    }

    // This is the record<ByteString, ByteString> conversion. The ByteString conversion of
    // a string key returns the key itself, and own keys are unique, so the converted
    // keys never repeat and the pairs need no ordered map.
    const keys = ReflectOwnKeys(value);
    const pairs: string[][] = [];

    for (let index = 0; index < keys.length; index++) {
        const key = keys[index];

        if (!ObjectPrototypePropertyIsEnumerable(value, key)) {
            continue;
        }

        // A validated name is a ByteString. A symbol key is never found, and it fails the
        // string conversion.
        const name =
            validatedNames[key as string] === undefined
                ? convert.toByteString(key, `${context} key`)
                : (key as string);
        const headerValue = convert.toByteString(value[key], `${context}[${name}]`);

        pairs[pairs.length] = [name, headerValue];
    }

    return pairs;
}

// https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
// The result is flat: name, value, name, value.
function sortAndCombine(record: HeadersRecord): string[] {
    if (record.sorted !== null) {
        return record.sorted;
    }

    const unique: string[] = [];

    for (let index = 0; index < record.names.length; index++) {
        const name = record.names[index];
        let seen = false;

        for (let other = 0; other < unique.length; other++) {
            if (unique[other] === name) {
                seen = true;
                break;
            }
        }

        if (!seen) {
            unique[unique.length] = name;
        }
    }

    ArrayPrototypeSort(unique, compareNames);

    const sorted: string[] = [];

    for (let index = 0; index < unique.length; index++) {
        const name = unique[index];

        if (name === 'set-cookie') {
            for (let entry = 0; entry < record.names.length; entry++) {
                if (record.names[entry] === name) {
                    sorted[sorted.length] = name;
                    sorted[sorted.length] = record.values[entry];
                }
            }
        } else {
            sorted[sorted.length] = name;
            sorted[sorted.length] = getHeader(record, name) as string;
        }
    }

    record.sorted = sorted;

    return sorted;
}

function compareNames(left: string, right: string): number {
    if (left < right) {
        return -1;
    }

    return left > right ? 1 : 0;
}

// The record of a Headers object that an algorithm is constructing. The constructor adopts
// it instead of converting arguments. It is set only while createHeaders() runs the
// intrinsic constructor, so user code never observes it.
let pendingRecord: HeadersRecord | undefined;

export let headersRecord: (value: unknown) => HeadersRecord;

export class Headers {
    #state: HeadersRecord;

    constructor(init: unknown = undefined) {
        fetchMarkUncloneable(this);
        if (pendingRecord !== undefined) {
            this.#state = pendingRecord;
            pendingRecord = undefined;

            return;
        }

        const record: HeadersRecord = {
            names: [],
            values: [],
            guard: 'none',
            sorted: null,
        };

        if (init !== undefined) {
            const pairs = toHeadersInit(init, "Failed to construct 'Headers': init");

            fillHeaders(record, pairs);
        }

        this.#state = record;
    }

    static {
        headersRecord = (value) => {
            if (!isObject(value) || !(#state in value)) {
                throw illegalInvocation('Headers');
            }

            return (value as Headers).#state;
        };
    }

    append(name: unknown, value: unknown): void {
        const record = headersRecord(this);
        const context = "Failed to execute 'append' on 'Headers'";

        requiredArguments(arguments.length, 2, context);

        const convert = conversions();
        const headerName = convert.toByteString(name, `${context}: name`);
        const headerValue = convert.toByteString(value, `${context}: value`);

        appendHeader(record, headerName, headerValue);
    }

    // https://fetch.spec.whatwg.org/#dom-headers-delete
    delete(name: unknown): void {
        const record = headersRecord(this);
        const context = "Failed to execute 'delete' on 'Headers'";

        requiredArguments(arguments.length, 1, context);

        const headerName = conversions().toByteString(name, `${context}: name`);

        validateName(headerName);

        if (record.guard === 'immutable') {
            throw new TypeError('Headers are immutable');
        }

        const lowercase = StringPrototypeToLowerCase(headerName);

        if (
            record.guard === 'request-no-cors' &&
            !isNoCorsSafelistedName(lowercase) &&
            lowercase !== 'range'
        ) {
            return;
        }

        if (!hasHeader(record, lowercase)) {
            return;
        }

        removeAll(record, lowercase);

        if (record.guard === 'request-no-cors') {
            removeAll(record, 'range');
        }
    }

    get(name: unknown): string | null {
        const record = headersRecord(this);
        const context = "Failed to execute 'get' on 'Headers'";

        requiredArguments(arguments.length, 1, context);

        const headerName = conversions().toByteString(name, `${context}: name`);

        validateName(headerName);

        return getHeader(record, StringPrototypeToLowerCase(headerName));
    }

    getSetCookie(): string[] {
        const record = headersRecord(this);
        const values: string[] = [];

        for (let index = 0; index < record.names.length; index++) {
            if (record.names[index] === 'set-cookie') {
                values[values.length] = record.values[index];
            }
        }

        return values;
    }

    has(name: unknown): boolean {
        const record = headersRecord(this);
        const context = "Failed to execute 'has' on 'Headers'";

        requiredArguments(arguments.length, 1, context);

        const headerName = conversions().toByteString(name, `${context}: name`);

        validateName(headerName);

        return hasHeader(record, StringPrototypeToLowerCase(headerName));
    }

    // https://fetch.spec.whatwg.org/#dom-headers-set
    set(name: unknown, value: unknown): void {
        const record = headersRecord(this);
        const context = "Failed to execute 'set' on 'Headers'";

        requiredArguments(arguments.length, 2, context);

        const convert = conversions();
        const headerName = convert.toByteString(name, `${context}: name`);
        const headerValue = normalizeHeaderValue(convert.toByteString(value, `${context}: value`));

        validate(record, headerName, headerValue);

        const lowercase = StringPrototypeToLowerCase(headerName);

        if (record.guard === 'request-no-cors' && !isNoCorsSafelisted(lowercase, headerValue)) {
            return;
        }

        setHeader(record, lowercase, headerValue);

        if (record.guard === 'request-no-cors') {
            removeAll(record, 'range');
        }
    }

    entries(): IterableIterator<[string, string]> {
        return createIterator(headersRecord(this), 'entries');
    }

    keys(): IterableIterator<string> {
        return createIterator(headersRecord(this), 'keys');
    }

    values(): IterableIterator<string> {
        return createIterator(headersRecord(this), 'values');
    }

    forEach(callback: unknown, thisArg: unknown = undefined): void {
        const record = headersRecord(this);
        const context = "Failed to execute 'forEach' on 'Headers'";

        requiredArguments(arguments.length, 1, context);

        if (typeof callback !== 'function') {
            throw new TypeError(`${context}: parameter 1 is not of type 'Function'.`);
        }

        for (let index = 0; ; index += 2) {
            const pairs = sortAndCombine(record);

            if (index >= pairs.length) {
                return;
            }

            ReflectApply(callback, thisArg, [pairs[index + 1], pairs[index], this]);
        }
    }

    declare [Symbol.iterator]: () => IterableIterator<[string, string]>;
}

// https://fetch.spec.whatwg.org/#concept-header-list-set
export function setHeader(record: HeadersRecord, name: string, value: string): void {
    const names = record.names;
    const values = record.values;
    let found = false;
    let write = 0;

    for (let read = 0; read < names.length; read++) {
        if (names[read] !== name) {
            names[write] = names[read];
            values[write] = values[read];
            write++;
        } else if (!found) {
            found = true;
            names[write] = name;
            values[write] = value;
            write++;
        }
    }

    names.length = write;
    values.length = write;

    if (!found) {
        names[names.length] = name;
        values[values.length] = value;
    }

    record.sorted = null;
}

/** A Headers object over a new header list with the given guard. */
export function createHeaders(guard: Guard, names: string[] = [], values: string[] = []): Headers {
    pendingRecord = { names, values, guard, sorted: null };

    try {
        return new Headers();
    } finally {
        pendingRecord = undefined;
    }
}

let pendingIterator: { record: HeadersRecord; kind: string } | undefined;

// https://webidl.spec.whatwg.org/#es-default-iterator-object
class HeadersIterator {
    #record: HeadersRecord | undefined;
    #kind = 'entries';
    #index = 0;

    constructor() {
        if (pendingIterator === undefined) {
            throw new TypeError('Illegal constructor');
        }

        this.#record = pendingIterator.record;
        this.#kind = pendingIterator.kind;
        pendingIterator = undefined;
    }

    next(): IteratorResult<unknown> {
        if (!isObject(this) || !(#index in this)) {
            throw illegalInvocation('Headers Iterator');
        }

        if (this.#record === undefined) {
            return { value: undefined, done: true };
        }

        const pairs = sortAndCombine(this.#record);

        if (this.#index >= pairs.length) {
            this.#record = undefined;

            return { value: undefined, done: true };
        }

        const name = pairs[this.#index];
        const value = pairs[this.#index + 1];

        this.#index += 2;

        if (this.#kind === 'keys') {
            return { value: name, done: false };
        }

        if (this.#kind === 'values') {
            return { value, done: false };
        }

        return { value: [name, value], done: false };
    }
}

function createIterator(record: HeadersRecord, kind: string): any {
    pendingIterator = { record, kind };

    try {
        return new HeadersIterator();
    } finally {
        pendingIterator = undefined;
    }
}

ObjectSetPrototypeOf(
    HeadersIterator.prototype,
    ObjectGetPrototypeOf(ObjectGetPrototypeOf([][SymbolIterator]())),
);
ReflectDeleteProperty(HeadersIterator.prototype, 'constructor');
ObjectDefineProperty(HeadersIterator.prototype, 'next', {
    __proto__: null,
    enumerable: true,
} as PropertyDescriptor);
ObjectDefineProperty(HeadersIterator.prototype, SymbolToStringTag, {
    __proto__: null,
    value: 'Headers Iterator',
    configurable: true,
} as PropertyDescriptor);
ObjectDefineProperty(Headers.prototype, SymbolIterator, {
    __proto__: null,
    value: Headers.prototype.entries,
    writable: true,
    enumerable: false,
    configurable: true,
} as PropertyDescriptor);

defineInterface(Headers.prototype, 'Headers', [
    'append',
    'delete',
    'get',
    'getSetCookie',
    'has',
    'set',
    'entries',
    'keys',
    'values',
    'forEach',
]);
