import { primordials } from 'tuki:core/primordials';
import { createNetworkResponse } from 'tuki:fetch/interfaces';
import type { Response } from 'tuki:fetch/interfaces';
import { parseMimeType, serializeMimeType } from 'tuki:fetch/mime';
import { createBytesReadableStream } from 'tuki:streams/private';
import { percentDecode } from 'tuki:url/private';

const {
    MathFloor,
    StringPrototypeCharCodeAt,
    StringPrototypeIndexOf,
    StringPrototypeSlice,
    StringPrototypeStartsWith,
    StringPrototypeToLowerCase,
    TypeError,
    TypedArrayLength,
    Uint8Array,
} = primordials;

function isAsciiWhitespace(byte: number): boolean {
    return byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;
}

function base64Value(byte: number): number {
    if (byte >= 0x41 && byte <= 0x5a) return byte - 0x41;
    if (byte >= 0x61 && byte <= 0x7a) return byte - 0x61 + 26;
    if (byte >= 0x30 && byte <= 0x39) return byte - 0x30 + 52;
    if (byte === 0x2b) return 62;
    if (byte === 0x2f) return 63;

    return -1;
}

function stripFragment(url: string): string {
    const fragment = StringPrototypeIndexOf(url, '#');

    return fragment === -1 ? url : StringPrototypeSlice(url, 0, fragment);
}

// https://fetch.spec.whatwg.org/#data-url-processor
function decodeDataURL(url: string): [string, Uint8Array] {
    const input = StringPrototypeSlice(stripFragment(url), 5);

    const comma = StringPrototypeIndexOf(input, ',');

    if (comma === -1) throw new TypeError('Invalid data URL');

    let start = 0;
    let end = comma;

    while (start < end && isAsciiWhitespace(StringPrototypeCharCodeAt(input, start))) start++;
    while (end > start && isAsciiWhitespace(StringPrototypeCharCodeAt(input, end - 1))) end--;

    let mimeType = StringPrototypeSlice(input, start, end);
    const encodedBody = percentDecode(StringPrototypeSlice(input, comma + 1));
    let base64Start = mimeType.length - 6;
    const hasBase64 =
        base64Start >= 0 &&
        StringPrototypeToLowerCase(StringPrototypeSlice(mimeType, base64Start)) === 'base64';

    if (hasBase64) {
        while (
            base64Start > 0 &&
            StringPrototypeCharCodeAt(mimeType, base64Start - 1) === 0x20
        ) {
            base64Start--;
        }
    }

    const base64Separator =
        hasBase64 &&
        base64Start > 0 &&
        StringPrototypeCharCodeAt(mimeType, base64Start - 1) === 0x3b
            ? base64Start - 1
            : -1;
    let body = encodedBody;

    if (base64Separator !== -1) {
        mimeType = StringPrototypeSlice(mimeType, 0, base64Separator);

        // The percent decoder returns an owned buffer. Compact ASCII whitespace in place.
        const compact = encodedBody;
        const encodedLength = TypedArrayLength(encodedBody);
        let compactLength = 0;

        for (let index = 0; index < encodedLength; index++) {
            const byte = encodedBody[index];

            if (isAsciiWhitespace(byte)) continue;

            compact[compactLength++] = byte;
        }

        let length = compactLength;

        if (length % 4 === 0) {
            if (compact[length - 1] === 0x3d) length--;

            if (compact[length - 1] === 0x3d) length--;
        }

        if (length % 4 === 1) throw new TypeError('Invalid data URL');

        body = new Uint8Array(MathFloor((length * 6) / 8));
        let output = 0;

        for (let index = 0; index < length; index += 4) {
            const remaining = length - index;
            const first = base64Value(compact[index]);
            const second = base64Value(compact[index + 1]);

            if (first === -1 || second === -1) throw new TypeError('Invalid data URL');

            body[output++] = (first << 2) | (second >> 4);

            if (remaining > 2) {
                const third = base64Value(compact[index + 2]);

                if (third === -1) throw new TypeError('Invalid data URL');
                body[output++] = ((second & 0x0f) << 4) | (third >> 2);

                if (remaining > 3) {
                    const fourth = base64Value(compact[index + 3]);

                    if (fourth === -1) throw new TypeError('Invalid data URL');
                    body[output++] = ((third & 0x03) << 6) | fourth;
                }
            }
        }
    }

    if (StringPrototypeStartsWith(mimeType, ';')) mimeType = `text/plain${mimeType}`;

    const parsed = parseMimeType(mimeType);

    return [parsed === null ? 'text/plain;charset=US-ASCII' : serializeMimeType(parsed), body];
}

export function fetchDataURL(url: string, method: string): Response {
    const decoded = decodeDataURL(url);
    const contentType = decoded[0];
    const stream = method === 'HEAD' ? null : createBytesReadableStream(decoded[1]);

    return createNetworkResponse(
        200,
        'OK',
        [stripFragment(url)],
        ['content-type'],
        [contentType],
        stream,
    );
}
