import { primordials } from 'tuki:core/primordials';
import { isToken, isQuotedStringToken, parseMimeType, serializeMimeType, essence } from 'tuki:webidl/mime';
import type { MimeType } from 'tuki:webidl/mime';
import { invalidArgValue } from 'tuki:node/errors';

const {
    Map, MapPrototypeGet, MapPrototypeSet, MapPrototypeHas, MapPrototypeDelete,
    MapPrototypeEntries, SymbolIterator, StringPrototypeToLowerCase, String: StringCtor,
    TypeError, ObjectDefineProperty,
} = primordials;

function toString(value: unknown): string {
    if (typeof value === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string');
    return StringCtor(value);
}

let attachParameters: (instance: MIMEParams, parameters: Map<string, string>) => void;

export class MIMEParams {
    #parameters: Map<string, string>;

    constructor() {
        this.#parameters = new Map();
    }

    static {
        attachParameters = (instance, parameters) => {
            instance.#parameters = parameters;
        };
    }

    delete(name: unknown): void {
        MapPrototypeDelete(this.#parameters, StringPrototypeToLowerCase(toString(name)));
    }

    get(name: unknown): string | null {
        return MapPrototypeGet(this.#parameters, StringPrototypeToLowerCase(toString(name))) ?? null;
    }

    has(name: unknown): boolean {
        return MapPrototypeHas(this.#parameters, StringPrototypeToLowerCase(toString(name)));
    }

    set(name: unknown, value: unknown): void {
        const key = StringPrototypeToLowerCase(toString(name));
        const text = toString(value);
        if (!isToken(key)) throw invalidArgValue('name', name, 'is not a valid MIME parameter name');
        if (!isQuotedStringToken(text)) throw invalidArgValue('value', value, 'is not a valid MIME parameter value');
        MapPrototypeSet(this.#parameters, key, text);
    }

    entries() {
        return MapPrototypeEntries(this.#parameters);
    }

    *keys() {
        const iterator = MapPrototypeEntries(this.#parameters);
        while (true) {
            const entry = primordials.MapIteratorPrototypeNext(iterator);
            if (entry.done) return;
            yield entry.value[0];
        }
    }

    *values() {
        const iterator = MapPrototypeEntries(this.#parameters);
        while (true) {
            const entry = primordials.MapIteratorPrototypeNext(iterator);
            if (entry.done) return;
            yield entry.value[1];
        }
    }

    [SymbolIterator]() {
        return MapPrototypeEntries(this.#parameters);
    }
}

export class MIMEType {
    #record: MimeType;
    #params: MIMEParams | undefined;

    constructor(input: unknown) {
        const value = toString(input);
        const parsed = parseMimeType(value);
        if (parsed === null) throw invalidArgValue('input', value, 'is not a valid MIME type');
        this.#record = parsed;
    }

    get type(): string { return this.#record.type; }
    set type(value: unknown) {
        const text = toString(value);
        if (!isToken(text)) throw invalidArgValue('type', value, 'is not a valid MIME type');
        this.#record.type = StringPrototypeToLowerCase(text);
    }

    get subtype(): string { return this.#record.subtype; }
    set subtype(value: unknown) {
        const text = toString(value);
        if (!isToken(text)) throw invalidArgValue('subtype', value, 'is not a valid MIME subtype');
        this.#record.subtype = StringPrototypeToLowerCase(text);
    }

    get essence(): string { return essence(this.#record); }
    get params(): MIMEParams {
        if (this.#params === undefined) {
            const params = new MIMEParams();
            attachParameters(params, this.#record.parameters);
            this.#params = params;
        }
        return this.#params;
    }

    toString(): string { return serializeMimeType(this.#record); }
    toJSON(): string { return serializeMimeType(this.#record); }
}

ObjectDefineProperty(MIMEParams.prototype, SymbolIterator, {
    value: MIMEParams.prototype.entries, writable: true, configurable: true,
});
ObjectDefineProperty(MIMEType.prototype, 'toJSON', {
    value: MIMEType.prototype.toString, writable: true, configurable: true,
});
