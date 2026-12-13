// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('first use and cached URL operations ignore mutable intrinsics', () => {
    const NativeURL = URL;
    const NativeParams = URLSearchParams;
    const NativePattern = URLPattern;
    const arrayIterator = Array.prototype[Symbol.iterator];
    const stringSlice = String.prototype.slice;
    const regexpExec = RegExp.prototype.exec;
    const wellFormed = String.prototype.toWellFormed;
    const bad = () => {
        throw new Error('Mutated intrinsic was called');
    };
    let href;
    let match;
    let serialized;

    try {
        globalThis.URL = bad;
        globalThis.URLSearchParams = bad;
        globalThis.URLPattern = bad;
        String.prototype.slice = bad;
        String.prototype.toWellFormed = bad;
        RegExp.prototype.exec = bad;
        Array.prototype[Symbol.iterator] = bad;

        Object.defineProperty(Object.prototype, 'origin', { configurable: true, get: bad });
        Object.defineProperty(Object.prototype, 'required', { configurable: true, get: bad });
        Object.defineProperty(Object.prototype, 'defaultValue', { configurable: true, get: bad });

        const value = new NativeURL('https://名.test/a?x=%FF');
        const params = new NativeParams('x=%FF');
        const pattern = new NativePattern({ pathname: '/:id' });

        params.append('extra', 'value');
        value.searchParams.set('name', '\ud800');
        if (value.origin !== 'https://xn--eqr.test') {
            throw new Error('URL origin read a property from Object.prototype');
        }

        href = value.href;
        serialized = params.toString();
        match = pattern.exec('https://example.test/value').pathname.groups.id;
    } finally {
        delete Object.prototype.origin;
        delete Object.prototype.required;
        delete Object.prototype.defaultValue;
        globalThis.URL = NativeURL;
        globalThis.URLSearchParams = NativeParams;
        globalThis.URLPattern = NativePattern;
        Array.prototype[Symbol.iterator] = arrayIterator;
        String.prototype.slice = stringSlice;
        String.prototype.toWellFormed = wellFormed;
        RegExp.prototype.exec = regexpExec;
    }

    equal(href, 'https://xn--eqr.test/a?x=%EF%BF%BD&name=%EF%BF%BD');
    equal(serialized, 'x=%EF%BF%BD&extra=value');
    equal(match, 'value');
});
