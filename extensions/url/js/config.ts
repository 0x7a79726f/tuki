import { requiredArguments } from 'tuki:webidl/interfaces';
import { primordials } from 'tuki:core/primordials';

const { TypeError } = primordials;

export let nodeCompatibility = false;

export function enableNodeCompatibility(): void {
    nodeCompatibility = true;
}

export function urlTypeError(message: string, code: string): TypeError {
    const error: TypeError & { code?: string } = new TypeError(message);

    if (nodeCompatibility) {
        error.code = code;
    }

    return error;
}

export function invalidURL(input: string, base?: string): TypeError {
    const error: TypeError & { input?: string; base?: string } = urlTypeError(
        'Invalid URL',
        'ERR_INVALID_URL',
    );

    if (nodeCompatibility) {
        error.input = input;

        if (base !== undefined) {
            error.base = base;
        }
    }

    return error;
}

export function requiredURLArguments(present: number, required: number, context: string): void {
    if (present >= required) {
        return;
    }

    if (nodeCompatibility) {
        let message: string;

        if (required === 2) {
            message = 'The "name" and "value" arguments must be specified';
        } else {
            const urlArgument =
                context === 'URL' || context === 'URL.parse' || context === 'URL.canParse';
            const name = urlArgument ? 'url' : 'name';

            message = `The "${name}" argument must be specified`;
        }

        throw urlTypeError(message, 'ERR_MISSING_ARGS');
    }

    requiredArguments(present, required, context);
}

let callbackError: ((value: unknown) => TypeError) | undefined;

export function setCallbackError(factory: (value: unknown) => TypeError): void {
    callbackError = factory;
}

export function invalidCallback(value: unknown): TypeError {
    return callbackError === undefined
        ? new TypeError('URLSearchParams.forEach callback must be callable')
        : callbackError(value);
}
