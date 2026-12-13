// URL.createObjectURL() and URL.revokeObjectURL() from the File API:
// https://w3c.github.io/FileAPI/#creating-revoking
//
// They call the URL parser through its native operations, so replacing URL methods or
// accessors does not affect them.
import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { blobRecordOf } from 'tuki:blob/interfaces';
import { objectUrlCreate, objectUrlRevoke } from 'tuki:blob/ops';
import { URL } from 'tuki:url/interfaces';
import { urlGet, urlParse } from 'tuki:url/ops';
import { requiredArguments } from 'tuki:webidl/interfaces';

type Conversions = typeof import('tuki:webidl/conversions');

const { ObjectDefineProperty, StringPrototypeIndexOf, StringPrototypeSlice, TypeError } =
    primordials;

const loadConversions = lazyModule<Conversions>('tuki:webidl/conversions');
let toUSVString: Conversions['toUSVString'] | undefined;

function createObjectURL(obj: unknown): string {
    requiredArguments(arguments.length, 1, "Failed to execute 'createObjectURL' on 'URL'");

    const record = blobRecordOf(obj);

    if (record === undefined) {
        throw new TypeError(
            "Failed to execute 'createObjectURL' on 'URL': parameter 1 is not of type 'Blob'",
        );
    }

    return objectUrlCreate(record.handle, record.type);
}

function revokeObjectURL(url: unknown): void {
    requiredArguments(arguments.length, 1, "Failed to execute 'revokeObjectURL' on 'URL'");

    toUSVString ??= loadConversions().toUSVString;

    const parsed = urlParse(toUSVString(url, "Failed to execute 'revokeObjectURL' on 'URL': url"));

    if (parsed == null || urlGet(parsed, 'protocol') !== 'blob:') {
        return;
    }

    // Entries are keyed by the serialized URL without its fragment.
    let serialized = urlGet(parsed, 'href');
    const fragment = StringPrototypeIndexOf(serialized, '#');

    if (fragment !== -1) {
        serialized = StringPrototypeSlice(serialized, 0, fragment);
    }

    objectUrlRevoke(serialized);
}

function defineStatic(name: string, method: Function): void {
    ObjectDefineProperty(URL, name, {
        __proto__: null,
        value: method,
        writable: true,
        enumerable: true,
        configurable: true,
    } as PropertyDescriptor);
}

defineStatic('createObjectURL', createObjectURL);
defineStatic('revokeObjectURL', revokeObjectURL);
