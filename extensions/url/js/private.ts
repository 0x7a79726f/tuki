import { nodeCompatibility, urlTypeError } from 'tuki:url/config';
import { primordials } from 'tuki:core/primordials';
import { isObject } from 'tuki:webidl/interfaces';
import { toRecord, toSequence, toUSVString } from 'tuki:webidl/conversions';
import { paramsCreate } from 'tuki:url/ops';
import type { NativeURL } from 'tuki:url/ops';

export { URL, URLSearchParams, isURL } from 'tuki:url/interfaces';
export { URLPattern } from 'tuki:url/pattern';
export {
    fileUrlFromPath,
    percentDecode,
    idnaToAscii,
    domainToAscii,
    domainToUnicode,
} from 'tuki:url/ops';
export { toDOMString, toUSVString } from 'tuki:webidl/conversions';

const {
    ArrayIsArray,
    MapIteratorPrototypeNext,
    MapPrototypeEntries,
    ReflectApply,
    SymbolIterator,
    TypeError,
} = primordials;

export function constructParams(init: unknown): NativeURL {
    if (!isObject(init)) {
        return paramsCreate(init == null ? '' : toUSVString(init, 'URLSearchParams'));
    }

    const method = init[SymbolIterator];
    const entries: string[] = [];

    if (method !== undefined && method !== null) {
        if (typeof method !== 'function') {
            throw urlTypeError('Query pairs must be iterable', 'ERR_ARG_NOT_ITERABLE');
        }

        if (nodeCompatibility) {
            // Node intentionally merges iteration and conversion. Its for-of
            // closes the outer iterator on an invalid tuple, unlike Web IDL's
            // sequence conversion. Array tuples are validated before coercion.
            for (const pair of init as Iterable<unknown>) {
                if (ArrayIsArray(pair)) {
                    if (pair.length !== 2) {
                        throw urlTypeError(
                            'Each query pair must be an iterable [name, value] tuple',
                            'ERR_INVALID_TUPLE',
                        );
                    }

                    entries[entries.length] = toUSVString(pair[0], 'name');
                    entries[entries.length] = toUSVString(pair[1], 'value');
                } else {
                    if (!isObject(pair) || typeof pair[SymbolIterator] !== 'function') {
                        throw urlTypeError(
                            'Each query pair must be an iterable [name, value] tuple',
                            'ERR_INVALID_TUPLE',
                        );
                    }

                    let length = 0;

                    for (const element of pair as Iterable<unknown>) {
                        entries[entries.length] = toUSVString(element, 'query pair');
                        length++;
                    }

                    if (length !== 2) {
                        throw urlTypeError(
                            'Each query pair must be an iterable [name, value] tuple',
                            'ERR_INVALID_TUPLE',
                        );
                    }
                }
            }

            return paramsCreate('', entries);
        }

        // The union conversion reads @@iterator once. Sequence conversion then
        // consumes that method, preserving getters and coercion side effects.
        const iterable = {
            [SymbolIterator]() {
                return ReflectApply(method, init, []);
            },
        };
        const pairs = toSequence(
            iterable,
            (value, context) => {
                const pair = toSequence(value, toUSVString, context);

                if (pair.length !== 2) {
                    throw new TypeError('Each query pair must contain exactly two items');
                }

                return pair;
            },
            'URLSearchParams',
        );

        for (let index = 0; index < pairs.length; index++) {
            entries[entries.length] = pairs[index][0];
            entries[entries.length] = pairs[index][1];
        }
    } else {
        const record = toRecord(init, toUSVString, toUSVString, 'URLSearchParams');
        const iterator = MapPrototypeEntries(record);

        while (true) {
            const entry = MapIteratorPrototypeNext(iterator);

            if (entry.done) {
                break;
            }

            entries[entries.length] = entry.value[0];
            entries[entries.length] = entry.value[1];
        }
    }

    return paramsCreate('', entries);
}
