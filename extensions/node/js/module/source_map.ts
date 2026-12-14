// module.SourceMap, ported from Node's lib/internal/source_map/source_map.js, which is
// derived from Chromium's DevTools source map parser.

import { validateObject } from 'tuki:node/errors';
import { primordials } from 'tuki:core/primordials';

const {
    ArrayIsArray,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeSort,
    ObjectPrototypeHasOwnProperty,
    StringPrototypeCharAt,
} = primordials;

const VLQ_BASE_SHIFT = 5;
const VLQ_BASE_MASK = (1 << 5) - 1;
const VLQ_CONTINUATION_MASK = 1 << 5;
const BASE64_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

let base64Map: Record<string, number> | undefined;

function base64Digits(): Record<string, number> {
    if (base64Map === undefined) {
        base64Map = { __proto__: null } as unknown as Record<string, number>;

        for (let index = 0; index < BASE64_DIGITS.length; index++) {
            base64Map[StringPrototypeCharAt(BASE64_DIGITS, index)] = index;
        }
    }

    return base64Map;
}

class StringCharIterator {
    #string: string;
    #position = 0;

    constructor(string: string) {
        this.#string = string;
    }

    next(): string {
        return StringPrototypeCharAt(this.#string, this.#position++);
    }

    peek(): string {
        return StringPrototypeCharAt(this.#string, this.#position);
    }

    hasNext(): boolean {
        return this.#position < this.#string.length;
    }
}

function isSeparator(character: string): boolean {
    return character === ',' || character === ';';
}

function decodeVLQ(iterator: StringCharIterator): number {
    const digits = base64Digits();
    let result = 0;
    let shift = 0;
    let digit: number;

    do {
        digit = digits[iterator.next()];
        result += (digit & VLQ_BASE_MASK) << shift;
        shift += VLQ_BASE_SHIFT;
    } while (digit & VLQ_CONTINUATION_MASK);

    const negative = result & 1;

    // The unsigned shift moves bit 32 into bit 31 and clears bit 32.
    result >>>= 1;

    if (!negative) {
        return result;
    }

    // ORing in the sign bit makes a negated zero come out as -2^31, as in Node.
    return -result | (1 << 31);
}

function cloneSourceMapV3(payload: unknown): Record<string, any> {
    validateObject(payload, 'payload');

    const clone = { ...(payload as Record<string, any>) };

    for (const key in clone) {
        if (ObjectPrototypeHasOwnProperty(clone, key) && ArrayIsArray(clone[key])) {
            clone[key] = ArrayPrototypeSlice(clone[key]);
        }
    }

    return clone;
}

type Mapping = [number, number, string?, number?, number?, string?];

function compareMappings(left: Mapping, right: Mapping): number {
    if (left[0] !== right[0]) {
        return left[0] - right[0];
    }

    return left[1] - right[1];
}

export class SourceMap {
    #payload: Record<string, any>;
    #mappings: Mapping[] = [];
    #lineLengths: number[] | undefined;

    constructor(payload: unknown, { lineLengths }: { lineLengths?: unknown } = {}) {
        this.#payload = cloneSourceMapV3(payload);
        this.#parseMappingPayload();

        if (ArrayIsArray(lineLengths) && lineLengths.length > 0) {
            this.#lineLengths = lineLengths;
        }
    }

    get payload(): Record<string, any> {
        return cloneSourceMapV3(this.#payload);
    }

    get lineLengths(): number[] | undefined {
        if (this.#lineLengths === undefined) {
            return undefined;
        }

        return ArrayPrototypeSlice(this.#lineLengths);
    }

    /** Zero-based lookup of the mapping at or before a generated position. */
    findEntry(lineOffset: number, columnOffset: number) {
        const mappings = this.#mappings;
        let first = 0;
        let count = mappings.length;

        while (count > 1) {
            const step = count >> 1;
            const middle = first + step;
            const mapping = mappings[middle];

            if (
                lineOffset < mapping[0] ||
                (lineOffset === mapping[0] && columnOffset < mapping[1])
            ) {
                count = step;
            } else {
                first = middle;
                count -= step;
            }
        }

        const entry = mappings[first];

        if (entry === undefined) {
            return {};
        }

        const beforeFirst =
            lineOffset < entry[0] || (lineOffset === entry[0] && columnOffset < entry[1]);

        if (first === 0 && beforeFirst) {
            return {};
        }

        return {
            generatedLine: entry[0],
            generatedColumn: entry[1],
            originalSource: entry[2],
            originalLine: entry[3],
            originalColumn: entry[4],
            name: entry[5],
        };
    }

    /** One-based lookup, as stack traces report positions. */
    findOrigin(lineNumber: number, columnNumber: number) {
        const range = this.findEntry(lineNumber - 1, columnNumber - 1) as Record<string, any>;

        if (
            range.originalSource === undefined ||
            range.originalLine === undefined ||
            range.originalColumn === undefined ||
            range.generatedLine === undefined ||
            range.generatedColumn === undefined
        ) {
            return {};
        }

        const lineOffset = lineNumber - range.generatedLine;
        const columnOffset = columnNumber - range.generatedColumn;

        return {
            name: range.name,
            fileName: range.originalSource,
            lineNumber: range.originalLine + lineOffset,
            columnNumber: range.originalColumn + columnOffset,
        };
    }

    #parseMappingPayload(): void {
        const sections = this.#payload.sections;

        if (sections) {
            for (let index = 0; index < sections.length; index++) {
                const section = sections[index];

                this.#parseMap(section.map, section.offset.line, section.offset.column);
            }
        } else {
            this.#parseMap(this.#payload, 0, 0);
        }

        ArrayPrototypeSort(this.#mappings, compareMappings);
    }

    #parseMap(map: Record<string, any>, lineNumber: number, columnNumber: number): void {
        const sources: string[] = [];
        let sourceIndex = 0;
        let sourceLineNumber = 0;
        let sourceColumnNumber = 0;
        let nameIndex = 0;

        for (let index = 0; index < map.sources.length; index++) {
            ArrayPrototypePush(sources, map.sources[index]);
        }

        const iterator = new StringCharIterator(map.mappings);
        let sourceURL = sources[sourceIndex];

        while (true) {
            if (iterator.peek() === ',') {
                iterator.next();
            } else {
                while (iterator.peek() === ';') {
                    lineNumber += 1;
                    columnNumber = 0;
                    iterator.next();
                }

                if (!iterator.hasNext()) {
                    break;
                }
            }

            columnNumber += decodeVLQ(iterator);

            if (isSeparator(iterator.peek())) {
                ArrayPrototypePush(this.#mappings, [lineNumber, columnNumber]);
                continue;
            }

            const sourceIndexDelta = decodeVLQ(iterator);

            if (sourceIndexDelta) {
                sourceIndex += sourceIndexDelta;
                sourceURL = sources[sourceIndex];
            }

            sourceLineNumber += decodeVLQ(iterator);
            sourceColumnNumber += decodeVLQ(iterator);

            let name: string | undefined;

            if (!isSeparator(iterator.peek())) {
                nameIndex += decodeVLQ(iterator);
                name = map.names?.[nameIndex];
            }

            ArrayPrototypePush(this.#mappings, [
                lineNumber,
                columnNumber,
                sourceURL,
                sourceLineNumber,
                sourceColumnNumber,
                name,
            ]);
        }
    }
}
