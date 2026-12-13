// Fetch-specific header extraction uses the shared MIME parser.
import { primordials } from 'tuki:core/primordials';
import { getHeader } from 'tuki:fetch/headers';
import type { HeadersRecord } from 'tuki:fetch/headers';
import { collectUntil, collectQuotedString, essence, parseMimeType } from 'tuki:webidl/mime';
import type { Cursor, MimeType } from 'tuki:webidl/mime';
export { essence, parseMimeType, serializeMimeType } from 'tuki:webidl/mime';
export type { MimeType } from 'tuki:webidl/mime';

const {
    MapPrototypeGet,
    MapPrototypeHas,
    MapPrototypeSet,
    StringPrototypeCharCodeAt,
    StringPrototypeSlice,
} = primordials;

// https://fetch.spec.whatwg.org/#concept-header-list-get-decode-split
function getDecodeSplit(record: HeadersRecord, name: string): string[] | null {
    const value = getHeader(record, name);

    if (value === null) {
        return null;
    }

    const cursor: Cursor = { input: value, position: 0 };
    const values: string[] = [];
    let temporary = '';

    while (true) {
        temporary += collectUntil(cursor, 0x22, 0x2c);

        if (
            cursor.position < value.length &&
            StringPrototypeCharCodeAt(value, cursor.position) === 0x22
        ) {
            temporary += collectQuotedString(cursor, false);

            if (cursor.position < value.length) {
                continue;
            }
        }

        values[values.length] = trimTabsAndSpaces(temporary);
        temporary = '';

        if (cursor.position >= value.length) {
            return values;
        }

        cursor.position++;
    }
}

function trimTabsAndSpaces(value: string): string {
    let start = 0;
    let end = value.length;

    while (start < end && isTabOrSpace(StringPrototypeCharCodeAt(value, start))) {
        start++;
    }

    while (end > start && isTabOrSpace(StringPrototypeCharCodeAt(value, end - 1))) {
        end--;
    }

    return StringPrototypeSlice(value, start, end);
}

function isTabOrSpace(code: number): boolean {
    return code === 0x09 || code === 0x20;
}

// https://fetch.spec.whatwg.org/#concept-header-extract-mime-type
export function extractMimeType(record: HeadersRecord): MimeType | null {
    const values = getDecodeSplit(record, 'content-type');

    if (values === null) {
        return null;
    }

    let charset: string | null = null;
    let currentEssence: string | null = null;
    let mimeType: MimeType | null = null;

    for (let index = 0; index < values.length; index++) {
        const temporary = parseMimeType(values[index]);

        if (temporary === null || essence(temporary) === '*/*') {
            continue;
        }

        mimeType = temporary;

        if (essence(mimeType) !== currentEssence) {
            charset = null;

            if (MapPrototypeHas(mimeType.parameters, 'charset')) {
                charset = MapPrototypeGet(mimeType.parameters, 'charset') as string;
            }

            currentEssence = essence(mimeType);
        } else if (!MapPrototypeHas(mimeType.parameters, 'charset') && charset !== null) {
            MapPrototypeSet(mimeType.parameters, 'charset', charset);
        }
    }

    return mimeType;
}
