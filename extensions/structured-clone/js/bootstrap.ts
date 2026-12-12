// structuredClone() from the HTML Standard:
// https://html.spec.whatwg.org/multipage/structured-data.html#dom-structuredclone
import { defineGlobal } from 'tuki:core/bootstrap';
import { lazyModule } from 'tuki:core/lazy';
import { requiredArguments } from 'tuki:webidl/interfaces';
import { structuredClone as cloneValue } from 'tuki:structured-clone/ops';

type Conversions = typeof import('tuki:webidl/conversions');

interface StructuredSerializeOptions {
    readonly transfer?: object[];
}

type OptionsConverter = (value: unknown, context: string) => StructuredSerializeOptions;

// Calls without options never load the Web IDL conversions.
const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
let toOptions: OptionsConverter | undefined;

function optionsConverter(): OptionsConverter {
    const { createDictionaryConverter, toSequence, toObject } = loadConversions();

    // `sequence<object> transfer = []`. An absent member is an empty transfer list, so it
    // needs no default array.
    toOptions = createDictionaryConverter<StructuredSerializeOptions>(
        'StructuredSerializeOptions',
        [
            {
                key: 'transfer',
                converter: (value: unknown, context: string) =>
                    toSequence(value, toObject, context),
            },
        ],
    );

    return toOptions;
}

// A method has no [[Construct]], like a Web IDL operation.
const operations = {
    structuredClone(value: unknown, options: unknown = undefined): unknown {
        requiredArguments(arguments.length, 1, 'structuredClone');

        // undefined and null convert to the default dictionary, whose transfer list is empty.
        if (options === undefined || options === null) {
            return cloneValue(value);
        }

        const { transfer } = (toOptions ?? optionsConverter())(options, 'structuredClone options');

        return cloneValue(value, transfer);
    },
};

defineGlobal('structuredClone', operations.structuredClone);
