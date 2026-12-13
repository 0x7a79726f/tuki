// File URL conversions follow Node.js v24.22.1 lib/internal/url.js.
import { primordials } from 'tuki:core/primordials';
import {
    URL,
    domainToAscii as nativeDomainToASCII,
    domainToUnicode as nativeDomainToUnicode,
    fileUrlFromPath,
    percentDecode,
} from 'tuki:url/private';
import { nativePath as path } from 'tuki:node/path-impl';
import { platform } from 'node:process';
import { bufferFrom, bufferConcat, bufferSlice } from 'tuki:node/buffer';
import { codedError, invalidArgType, invalidArgValue, validateString } from 'tuki:node/errors';

const {
    Boolean,
    ReflectApply,
    DecodeURIComponent,
    Number,
    StringPrototypeCharCodeAt,
    StringPrototypeIncludes,
    StringPrototypeIndexOf,
    StringPrototypeReplaceAll,
    StringPrototypeSlice,
    StringPrototypeStartsWith,
    TypeError,
} = primordials;
const isWindows = platform === 'win32';

// Node accepts URL objects from other realms, and deliberately uses this shape
// test for filesystem inputs. Legacy Url objects have auth and path properties.
export function isURL(value: any): boolean {
    return Boolean(
        value != null &&
        value.href &&
        value.protocol &&
        value.auth === undefined &&
        value.path === undefined,
    );
}

export function domainToASCII(domain: unknown): string {
    if (arguments.length < 1) {
        throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "domain" argument must be specified');
    }

    return nativeDomainToASCII(`${domain}`);
}

export function domainToUnicode(domain: unknown): string {
    if (arguments.length < 1) {
        throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "domain" argument must be specified');
    }

    return nativeDomainToUnicode(`${domain}`);
}

function checkedURL(value: any): any {
    if (typeof value === 'string') {
        value = new URL(value);
    } else if (!isURL(value)) {
        throw invalidArgType('path', 'of type string or an instance of URL', value);
    }

    if (value.protocol !== 'file:') {
        throw codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file');
    }

    return value;
}

function invalidPath(reason: string, url: any): never {
    const error: TypeError & { input?: string } = codedError(
        TypeError,
        'ERR_INVALID_FILE_URL_PATH',
        `File URL path ${reason}`,
    );

    error.input = url;

    throw error;
}

function validateHost(url: any): void {
    if (url.hostname !== '') {
        throw codedError(
            TypeError,
            'ERR_INVALID_FILE_URL_HOST',
            `File URL host must be "localhost" or empty on ${platform}`,
        );
    }
}

export function fileURLToPath(value: unknown, options: any = undefined): string {
    const windows = options?.windows;
    const url = checkedURL(value);
    const useWindows = windows ?? isWindows;

    if (!useWindows) {
        validateHost(url);
    }

    let pathname = url.pathname;

    for (let index = 0; index < pathname.length; index++) {
        if (pathname[index] !== '%') {
            continue;
        }

        const third = StringPrototypeCharCodeAt(pathname, index + 2) | 0x20;

        if (
            (pathname[index + 1] === '2' && third === 102) ||
            (useWindows && pathname[index + 1] === '5' && third === 99)
        ) {
            invalidPath(
                useWindows
                    ? 'must not include encoded \\ or / characters'
                    : 'must not include encoded / characters',
                url,
            );
        }
    }

    if (useWindows) {
        pathname = StringPrototypeReplaceAll(pathname, '/', '\\');
    }

    if (StringPrototypeIncludes(pathname, '%')) {
        pathname = DecodeURIComponent(pathname);
    }

    if (!useWindows) {
        return pathname;
    }

    if (url.hostname !== '') {
        return `\\\\${domainToUnicode(url.hostname)}${pathname}`;
    }

    const letter = StringPrototypeCharCodeAt(pathname, 1) | 0x20;

    if (letter < 97 || letter > 122 || pathname[2] !== ':') {
        invalidPath('must be absolute', url);
    }

    return StringPrototypeSlice(pathname, 1);
}

export function fileURLToPathBuffer(value: unknown, options: any = undefined): Uint8Array {
    const windows = options?.windows;
    const url = checkedURL(value);
    const useWindows = windows ?? isWindows;

    if (!useWindows) {
        validateHost(url);
    }

    const pathname = useWindows ? StringPrototypeReplaceAll(url.pathname, '/', '\\') : url.pathname;
    const decoded = bufferFrom(percentDecode(pathname));

    if (!useWindows) {
        return decoded;
    }

    if (url.hostname !== '') {
        return bufferConcat(
            [bufferFrom(`\\\\${domainToUnicode(url.hostname)}`), decoded],
            undefined,
        );
    }

    const letter = decoded[1] | 0x20;

    if (letter < 97 || letter > 122 || decoded[2] !== 58) {
        invalidPath('must be absolute', url);
    }

    return ReflectApply(bufferSlice, decoded, [1]);
}

export function pathToFileURL(filepath: unknown, options?: any): URL {
    validateString(filepath, 'path');

    const windows = options?.windows ?? isWindows;
    const isUNC = windows && StringPrototypeStartsWith(filepath, '\\\\');
    let resolved = filepath;

    if (!isUNC) {
        const resolve = windows ? path.win32.resolve : path.posix.resolve;

        resolved = resolve(filepath);
    }

    if (isUNC || (windows && StringPrototypeStartsWith(resolved, '\\\\'))) {
        const prefixLength = StringPrototypeStartsWith(resolved, '\\\\?\\UNC\\') ? 8 : 2;
        const hostnameEnd = StringPrototypeIndexOf(resolved, '\\', prefixLength);

        if (hostnameEnd === -1) {
            throw invalidArgValue('path', resolved, 'Missing UNC resource path');
        }

        if (hostnameEnd === 2) {
            throw invalidArgValue('path', resolved, 'Empty UNC servername');
        }

        const hostname = StringPrototypeSlice(resolved, prefixLength, hostnameEnd);

        return new URL(
            fileUrlFromPath(StringPrototypeSlice(resolved, hostnameEnd), true, hostname),
        );
    }

    const last = StringPrototypeCharCodeAt(filepath, filepath.length - 1);

    if ((last === 47 || (windows && last === 92)) && resolved[resolved.length - 1] !== path.sep) {
        resolved += '/';
    }

    return new URL(fileUrlFromPath(resolved, Boolean(windows)));
}

export function toPathIfFileURL(value: any): any {
    return isURL(value) ? fileURLToPath(value) : value;
}

export function urlToHttpOptions(url: any): any {
    // Node permits arrays and functions here, unlike its usual object validator.
    if (url === null || (typeof url !== 'object' && typeof url !== 'function')) {
        throw invalidArgType('url', 'of type object', url);
    }

    const { hostname, pathname, port, username, password, search } = url;
    const options: any = {
        __proto__: null,
        ...url,
        protocol: url.protocol,
        hostname:
            hostname && hostname[0] === '[' ? StringPrototypeSlice(hostname, 1, -1) : hostname,
        hash: url.hash,
        search,
        pathname,
        path: `${pathname || ''}${search || ''}`,
        href: url.href,
    };

    if (port !== '') {
        options.port = Number(port);
    }

    if (username || password) {
        options.auth = `${DecodeURIComponent(username)}:${DecodeURIComponent(password)}`;
    }

    return options;
}

export function formatWHATWG(
    url: URL,
    fragment: boolean,
    unicode: boolean,
    search: boolean,
    auth: boolean,
): string {
    // The native parser performs component changes and serializes once. Clone the
    // URL so formatting options cannot mutate the caller's instance.
    const copy = new URL(url.href);

    if (!fragment) {
        copy.hash = '';
    }

    if (!search) {
        copy.search = '';
    }

    if (!auth) {
        copy.username = '';
        copy.password = '';
    }

    const href = copy.href;

    if (!unicode || copy.hostname === '') {
        return href;
    }

    const hostname = copy.hostname;
    const start =
        copy.protocol.length +
        2 +
        (copy.username || copy.password
            ? copy.username.length + (copy.password ? copy.password.length + 1 : 0) + 1
            : 0);

    return (
        StringPrototypeSlice(href, 0, start) +
        domainToUnicode(hostname) +
        StringPrototypeSlice(href, start + hostname.length)
    );
}
