import { pathMatchGlob } from 'tuki:node/ops';
import { validateString } from 'tuki:node/errors';

export function matchGlob(path: string, pattern: string, windows: boolean): boolean {
    validateString(path, 'path');
    validateString(pattern, 'pattern');

    return pathMatchGlob(path, pattern, windows);
}
