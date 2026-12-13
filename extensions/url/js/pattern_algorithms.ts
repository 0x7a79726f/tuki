import { nodeCompatibility, urlTypeError } from 'tuki:url/config';
import { primordials } from 'tuki:core/primordials';
import { isObject } from 'tuki:webidl/interfaces';
import { createDictionaryConverter, toBoolean, toUSVString } from 'tuki:webidl/conversions';
import { patternCreate, patternComponents, patternMatch } from 'tuki:url/ops';
import type { DictionaryMember, DictionaryConverter } from 'tuki:webidl/conversions';
import type { NativePattern } from 'tuki:url/ops';

const { TypeError, ObjectSetPrototypeOf } = primordials;

function dictionary<T>(name: string, members: DictionaryMember[]): DictionaryConverter<T> {
    // Optional metadata fields must not read properties installed by user code
    // on Object.prototype before this lazy module is evaluated.
    for (let index = 0; index < members.length; index++) {
        ObjectSetPrototypeOf(members[index], null);
    }

    return createDictionaryConverter<T>(name, members);
}
const toInit = dictionary<Record<string, string>>('URLPatternInit', [
    { key: 'baseURL', converter: toUSVString },
    { key: 'hash', converter: toUSVString },
    { key: 'hostname', converter: toUSVString },
    { key: 'password', converter: toUSVString },
    { key: 'pathname', converter: toUSVString },
    { key: 'port', converter: toUSVString },
    { key: 'protocol', converter: toUSVString },
    { key: 'search', converter: toUSVString },
    { key: 'username', converter: toUSVString },
]);
const toOptions = dictionary<{ ignoreCase: boolean }>('URLPatternOptions', [
    { key: 'ignoreCase', converter: toBoolean, defaultValue: false },
]);

function toInput(value: unknown): string | Record<string, string> {
    if (nodeCompatibility && value != null && typeof value !== 'string' && !isObject(value)) {
        throw urlTypeError(
            'The input argument must be a string or an object',
            'ERR_INVALID_ARG_TYPE',
        );
    }

    return isObject(value) || value == null
        ? toInit(value, 'URLPattern input')
        : toUSVString(value, 'URLPattern input');
}

export interface PatternState {
    handle: NativePattern;
    components: Record<string, string> & { hasRegExpGroups: boolean };
}

export function construct(
    present: number,
    input: unknown,
    baseOrOptions: unknown,
    options: unknown,
): PatternState {
    const converted = toInput(input);
    let base: string | undefined;
    let optionValue: unknown;

    if (present >= 3) {
        if (nodeCompatibility && baseOrOptions != null && typeof baseOrOptions !== 'string') {
            throw urlTypeError('The baseURL argument must be a string', 'ERR_INVALID_ARG_TYPE');
        }

        base = toUSVString(baseOrOptions, 'URLPattern baseURL');
        optionValue = options;
    } else if (isObject(baseOrOptions) || baseOrOptions === null) {
        optionValue = baseOrOptions;
    } else if (baseOrOptions !== undefined) {
        if (nodeCompatibility && typeof baseOrOptions !== 'string') {
            throw urlTypeError(
                'The baseURL argument must be a string or an object',
                'ERR_INVALID_ARG_TYPE',
            );
        }

        base = toUSVString(baseOrOptions, 'URLPattern baseURL');
        optionValue = options;
    } else {
        optionValue = options;
    }

    if (nodeCompatibility && optionValue != null && !isObject(optionValue)) {
        throw urlTypeError('The options argument must be an object', 'ERR_INVALID_ARG_TYPE');
    }

    const convertedOptions = toOptions(optionValue, 'URLPattern options');

    if (typeof converted !== 'string' && base !== undefined) {
        throw urlTypeError(
            'A baseURL argument cannot be used with a URLPatternInit',
            'ERR_INVALID_URL_PATTERN',
        );
    }

    let handle: NativePattern;

    try {
        handle = patternCreate(converted, base, convertedOptions.ignoreCase);
    } catch (error) {
        if (nodeCompatibility) {
            throw urlTypeError(error.message, 'ERR_INVALID_URL_PATTERN');
        }

        throw error;
    }

    return { handle, components: patternComponents(handle) };
}

export function match(state: PatternState, input: unknown, base: unknown, testOnly: boolean): any {
    const converted = toInput(input);
    if (nodeCompatibility && base != null && typeof base !== 'string') {
        throw urlTypeError('The baseURL argument must be a string', 'ERR_INVALID_ARG_TYPE');
    }

    const baseURL = base === undefined ? undefined : toUSVString(base, 'URLPattern baseURL');

    if (typeof converted !== 'string' && baseURL !== undefined) {
        throw urlTypeError(
            'A baseURL argument cannot be used with a URLPatternInit',
            'ERR_OPERATION_FAILED',
        );
    }
    const result = patternMatch(state.handle, converted, baseURL, testOnly);

    if (testOnly || result === null) {
        return result;
    }

    const inputValue = typeof converted === 'string' ? converted : { ...converted };

    result.inputs = baseURL === undefined ? [inputValue] : [inputValue, baseURL];

    return result;
}
