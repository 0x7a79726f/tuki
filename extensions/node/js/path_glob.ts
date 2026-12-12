import { primordials } from 'tuki:core/primordials';
import { validateString } from 'tuki:node/errors';
import { platform } from 'node:process';

const {
    ArrayPrototypePush,
    StringPrototypeReplace,
    StringPrototypeSplit,
    StringPrototypeSlice,
    StringPrototypeIndexOf,
    StringPrototypeToLowerCase,
    StringPrototypeCharCodeAt,
} = primordials;

// Expand comma alternatives, including nested braces. Bound expansion to avoid
// exponential allocation for inputs such as repeated {a,b} groups.
function expand(pattern: string): string[] {
    const result = [pattern];

    for (let i = 0; i < result.length; i++) {
        const text = result[i];
        let start = -1;
        let depth = 0;
        let parts: string[] = [];
        let previous = 0;

        for (let j = 0; j < text.length; j++) {
            const ch = text[j];

            if (ch === '{') {
                if (depth++ === 0) {
                    start = j;
                    previous = j + 1;
                    parts = [];
                }
            } else if (ch === ',' && depth === 1) {
                ArrayPrototypePush(parts, StringPrototypeSlice(text, previous, j));
                previous = j + 1;
            } else if (ch === '}' && depth > 0 && --depth === 0 && parts.length > 0) {
                ArrayPrototypePush(parts, StringPrototypeSlice(text, previous, j));
                if (result.length + parts.length - 1 > 1024) return [];
                const prefix = StringPrototypeSlice(text, 0, start);
                const suffix = StringPrototypeSlice(text, j + 1);
                result[i] = prefix + parts[0] + suffix;

                for (let k = 1; k < parts.length; k++) {
                    ArrayPrototypePush(result, prefix + parts[k] + suffix);
                }

                i--;
                break;
            }
        }
    }

    return result;
}

function classMatches(pattern: string, start: number, end: number, ch: string) {
    let index = start;
    const negate = pattern[index] === '!' || pattern[index] === '^';
    if (negate) index++;

    let found = false;
    const code = StringPrototypeCharCodeAt(ch, 0);

    while (index < end) {
        const first = StringPrototypeCharCodeAt(pattern, index);
        if (index + 2 < end && pattern[index + 1] === '-') {
            const last = StringPrototypeCharCodeAt(pattern, index + 2);
            if (code >= first && code <= last) found = true;
            index += 3;
        } else {
            if (first === code) found = true;
            index++;
        }
    }

    return negate ? !found : found;
}

// Match a single component. A rolling DP row bounds memory to O(path length)
// and avoids catastrophic regexp backtracking for multiple adjacent wildcards.
function componentMatches(text: string, pattern: string, nocase: boolean): boolean {
    if (text === pattern) return true;
    if (text[0] === '.' && pattern[0] !== '.') return false;

    if (nocase) {
        text = StringPrototypeToLowerCase(text);
        pattern = StringPrototypeToLowerCase(pattern);
    }

    let previous: boolean[] = [true];
    for (let j = 1; j <= text.length; j++) previous[j] = false;

    for (let i = 0; i < pattern.length; i++) {
        const current: boolean[] = [];
        const ch = pattern[i];
        let close = -1;

        if (ch === '[') close = StringPrototypeIndexOf(pattern, ']', i + 1);
        current[0] = ch === '*' && previous[0];

        for (let j = 1; j <= text.length; j++) {
            if (ch === '*') {
                current[j] = previous[j] || current[j - 1];
            } else if (ch === '?') {
                current[j] = previous[j - 1];
            } else if (close > i + 1) {
                current[j] = previous[j - 1] && classMatches(pattern, i + 1, close, text[j - 1]);
            } else {
                current[j] = previous[j - 1] && ch === text[j - 1];
            }
        }

        if (close > i + 1) i = close;
        previous = current;
    }

    return previous[text.length] === true;
}

function matchParts(path: string, pattern: string, nocase: boolean): boolean {
    const parts = StringPrototypeSplit(path, /\/+/);
    const tokens = StringPrototypeSplit(pattern, /\/+/);

    // A terminal slash explicitly requires a directory-shaped path. Without
    // that constraint, a trailing slash on the input does not change matching.
    if (parts.length > 1 && parts[parts.length - 1] === '' && tokens[tokens.length - 1] !== '') {
        parts.length--;
    }

    let previous: boolean[] = [true];
    for (let i = 1; i <= parts.length; i++) previous[i] = false;

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const current: boolean[] = [token === '**' && previous[0]];
        for (let j = 1; j <= parts.length; j++) {
            const part = parts[j - 1];

            if (token === '**') {
                current[j] = previous[j] || (part !== '' && part[0] !== '.' && current[j - 1]);
            } else {
                current[j] = previous[j - 1] && componentMatches(part, token, nocase);
            }
        }

        previous = current;
    }

    return previous[parts.length] === true;
}

export function matchGlob(path: string, pattern: string, windows: boolean): boolean {
    validateString(path, 'path');
    validateString(pattern, 'pattern');

    // Node treats backslashes in patterns as separators, even on POSIX.
    pattern = StringPrototypeReplace(pattern, /\\/g, '/');
    if (windows) path = StringPrototypeReplace(path, /\\/g, '/');
    const alternatives = expand(pattern);
    const nocase = platform === 'win32' || platform === 'darwin';

    for (let i = 0; i < alternatives.length; i++) {
        if (matchParts(path, alternatives[i], nocase)) return true;
    }

    return false;
}
