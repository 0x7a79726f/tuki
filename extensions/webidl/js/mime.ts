// Shared MIME Sniffing algorithms for Web Fetch and Node's MIMEType.
import { primordials } from 'tuki:core/primordials';

const {
    Map,
    MapIteratorPrototypeNext,
    MapPrototypeEntries,
    MapPrototypeHas,
    MapPrototypeSet,
    StringPrototypeCharCodeAt,
    StringPrototypeSlice,
    StringPrototypeToLowerCase,
} = primordials;

export interface MimeType {
    type: string;
    subtype: string;
    parameters: Map<string, string>;
}

function isHttpWhitespace(code: number): boolean {
    return code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20;
}

function isQuotedStringTokenCode(code: number): boolean {
    return code === 0x09 || (code >= 0x20 && code <= 0x7e) || (code >= 0x80 && code <= 0xff);
}

function trimTrailingHttpWhitespace(value: string): string {
    let end = value.length;

    while (end > 0 && isHttpWhitespace(StringPrototypeCharCodeAt(value, end - 1))) {
        end--;
    }

    return StringPrototypeSlice(value, 0, end);
}

function trimHttpWhitespace(value: string): string {
    let start = 0;

    while (start < value.length && isHttpWhitespace(StringPrototypeCharCodeAt(value, start))) {
        start++;
    }

    return trimTrailingHttpWhitespace(StringPrototypeSlice(value, start));
}

// The position is shared by the collection helpers, as in the specification's algorithms.
export interface Cursor {
    input: string;
    position: number;
}

export function collectUntil(cursor: Cursor, first: number, second = -1): string {
    const start = cursor.position;

    while (cursor.position < cursor.input.length) {
        const code = StringPrototypeCharCodeAt(cursor.input, cursor.position);

        if (code === first || code === second) {
            break;
        }

        cursor.position++;
    }

    return StringPrototypeSlice(cursor.input, start, cursor.position);
}

// https://fetch.spec.whatwg.org/#collect-an-http-quoted-string
export function collectQuotedString(cursor: Cursor, extractValue: boolean): string {
    const start = cursor.position;
    let value = '';

    cursor.position++;

    while (true) {
        value += collectUntil(cursor, 0x22, 0x5c);

        if (cursor.position >= cursor.input.length) {
            break;
        }

        const quoteOrBackslash = StringPrototypeCharCodeAt(cursor.input, cursor.position);

        cursor.position++;

        if (quoteOrBackslash === 0x5c) {
            if (cursor.position >= cursor.input.length) {
                value += '\\';
                break;
            }

            value += cursor.input[cursor.position];
            cursor.position++;
        } else {
            break;
        }
    }

    return extractValue ? value : StringPrototypeSlice(cursor.input, start, cursor.position);
}

export function isQuotedStringToken(value: string): boolean {
    for (let index = 0; index < value.length; index++) {
        if (!isQuotedStringTokenCode(StringPrototypeCharCodeAt(value, index))) {
            return false;
        }
    }

    return true;
}

// https://mimesniff.spec.whatwg.org/#parse-a-mime-type
export function parseMimeType(input: string): MimeType | null {
    const cursor: Cursor = { input: trimHttpWhitespace(input), position: 0 };
    const type = collectUntil(cursor, 0x2f);

    if (!isToken(type) || cursor.position >= cursor.input.length) {
        return null;
    }

    cursor.position++;

    const subtype = trimTrailingHttpWhitespace(collectUntil(cursor, 0x3b));

    if (!isToken(subtype)) {
        return null;
    }

    const mimeType: MimeType = {
        type: StringPrototypeToLowerCase(type),
        subtype: StringPrototypeToLowerCase(subtype),
        parameters: new Map(),
    };

    while (cursor.position < cursor.input.length) {
        cursor.position++;

        while (
            cursor.position < cursor.input.length &&
            isHttpWhitespace(StringPrototypeCharCodeAt(cursor.input, cursor.position))
        ) {
            cursor.position++;
        }

        const name = StringPrototypeToLowerCase(collectUntil(cursor, 0x3b, 0x3d));

        if (cursor.position < cursor.input.length) {
            if (StringPrototypeCharCodeAt(cursor.input, cursor.position) === 0x3b) {
                continue;
            }

            cursor.position++;
        }

        if (cursor.position >= cursor.input.length) {
            break;
        }

        let value: string;

        if (StringPrototypeCharCodeAt(cursor.input, cursor.position) === 0x22) {
            value = collectQuotedString(cursor, true);
            collectUntil(cursor, 0x3b);
        } else {
            value = trimTrailingHttpWhitespace(collectUntil(cursor, 0x3b));

            if (value.length === 0) {
                continue;
            }
        }

        if (
            isToken(name) &&
            isQuotedStringToken(value) &&
            !MapPrototypeHas(mimeType.parameters, name)
        ) {
            MapPrototypeSet(mimeType.parameters, name, value);
        }
    }

    return mimeType;
}

export function essence(mimeType: MimeType): string {
    return `${mimeType.type}/${mimeType.subtype}`;
}

// https://mimesniff.spec.whatwg.org/#serialize-a-mime-type
export function serializeMimeType(mimeType: MimeType): string {
    let serialized = essence(mimeType);
    const iterator = MapPrototypeEntries(mimeType.parameters);

    while (true) {
        const entry = MapIteratorPrototypeNext(iterator);

        if (entry.done) {
            return serialized;
        }

        const name = entry.value[0];
        let value = entry.value[1];

        if (value.length === 0 || !isToken(value)) {
            let quoted = '"';

            for (let index = 0; index < value.length; index++) {
                const character = value[index];

                quoted += character === '"' || character === '\\' ? `\\${character}` : character;
            }

            value = `${quoted}"`;
        }

        serialized += `;${name}=${value}`;
    }
}


function isTokenCode(code: number): boolean {
    if (code >= 0x30 && code <= 0x39) {
        return true;
    }

    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
        return true;
    }

    switch (code) {
        case 0x21: // !
        case 0x23: // #
        case 0x24: // $
        case 0x25: // %
        case 0x26: // &
        case 0x27: // '
        case 0x2a: // *
        case 0x2b: // +
        case 0x2d: // -
        case 0x2e: // .
        case 0x5e: // ^
        case 0x5f: // _
        case 0x60: // `
        case 0x7c: // |
        case 0x7e: // ~
            return true;
        default:
            return false;
    }
}

export function isToken(value: string): boolean {
    if (value.length === 0) {
        return false;
    }

    for (let index = 0; index < value.length; index++) {
        if (!isTokenCode(StringPrototypeCharCodeAt(value, index))) {
            return false;
        }
    }

    return true;
}

