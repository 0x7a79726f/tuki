import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';

const { TypeError } = primordials;

export function invalidURL(input: unknown, base: unknown = undefined): TypeError {
    const error: TypeError & { input?: unknown; base?: unknown } = codedError(
        TypeError,
        'ERR_INVALID_URL',
        'Invalid URL',
    );

    error.input = input;

    if (base !== undefined) {
        error.base = base;
    }

    return error;
}
