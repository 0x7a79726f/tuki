// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('stack mapping uses captured callsite methods', async () => {
    const formatter = Error.prepareStackTrace;

    Error.prepareStackTrace = (error, sites) => sites;

    const sites = new Error().stack;
    const prototype = Object.getPrototypeOf(sites[0]);

    prototype.getFileName = () => {
        throw new Error('mutated CallSite');
    };
    prototype.getLineNumber = () => 99999;
    Error.prepareStackTrace = formatter;

    const stack = new Error('original').stack;

    assert(stack.includes('stack-mapping-uses-captured-callsite-methods.test.mjs:'), stack);
    assert(!stack.includes('99999'), stack);
});
