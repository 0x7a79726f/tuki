// Helpers for interface objects, branding, and argument counts. Interface modules
// import this module while bootstrapping, so it stays small. Type conversions live in
// `tuki:webidl/conversions`, which callers may load lazily.
import { primordials } from 'tuki:core/primordials';

const { TypeError, ObjectDefineProperty, SymbolToStringTag } = primordials;

export function isObject(value: unknown): value is object {
    return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

export function illegalConstructor(): TypeError {
    return new TypeError('Illegal constructor');
}

export function illegalInvocation(name: string): TypeError {
    return new TypeError(`Value of "this" must be of type ${name}`);
}

// Interface methods test their brand with a function that checks a private field, such
// as `(value) => isObject(value) && #brand in value`.
export function checkBrand(
    value: unknown,
    isInstance: (value: unknown) => boolean,
    name: string,
): void {
    if (!isInstance(value)) {
        throw illegalInvocation(name);
    }
}

// Web IDL throws a TypeError when fewer arguments are passed than the operation requires,
// before converting any of them.
export function requiredArguments(present: number, required: number, context: string): void {
    if (present >= required) {
        return;
    }

    const noun = required === 1 ? 'argument' : 'arguments';

    throw new TypeError(`${context}: ${required} ${noun} required, but only ${present} present.`);
}

// Interfaces without a constructor operation still need a class to create instances.
// Their constructors call `checkInternalConstruction()`, which only succeeds inside
// `constructInternally()`. The flag is consumed by the first check, so a constructor that
// runs during internal construction cannot reuse it.
let constructing = false;

export function constructInternally<T>(Interface: new () => T): T {
    constructing = true;

    try {
        return new Interface();
    } finally {
        constructing = false;
    }
}

export function checkInternalConstruction(): void {
    if (!constructing) {
        throw illegalConstructor();
    }

    constructing = false;
}

// Web IDL attributes and operations are enumerable, and interface prototype objects have
// a non-writable, non-enumerable, configurable @@toStringTag. Descriptors have no
// prototype so that properties added to Object.prototype cannot change them.
export function defineInterface(
    prototype: object,
    name: string,
    members: readonly (string | symbol)[],
): void {
    const enumerable = { __proto__: null, enumerable: true } as PropertyDescriptor;

    for (let index = 0; index < members.length; index++) {
        ObjectDefineProperty(prototype, members[index], enumerable);
    }

    ObjectDefineProperty(prototype, SymbolToStringTag, {
        __proto__: null,
        value: name,
        writable: false,
        enumerable: false,
        configurable: true,
    } as PropertyDescriptor);
}
