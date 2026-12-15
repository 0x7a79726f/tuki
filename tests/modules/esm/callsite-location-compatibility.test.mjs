import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('structured stacks expose the location and optional metadata used by depd', () => {
    const previous = Error.prepareStackTrace;

    try {
        Error.prepareStackTrace = (_error, sites) => sites;

        function capture() {
            const target = {};
            Error.captureStackTrace(target);
            return target.stack[0];
        }

        for (const site of [capture(), new Error().stack[0]]) {
            assert(typeof site.getFileName() === 'string');
            assert(site.getLineNumber() > 0);
            assert(site.getColumnNumber() > 0);
            equal(site.isEval(), false);
            equal(site.getEvalOrigin(), undefined);
            equal(site.getThis(), undefined);
            equal(site.getTypeName(), null);
            equal(site.getMethodName(), null);
            equal(site.getScriptNameOrSourceURL(), site.getFileName());

            // The same location and method lookup operations used by depd.
            let file = site.getFileName() || '<anonymous>';
            if (site.isEval()) file = site.getEvalOrigin() + ', ' + file;
            const location = [file, site.getLineNumber(), site.getColumnNumber()];
            location.name = site.getFunctionName();
            const context = site.getThis();
            const typeName = context && site.getTypeName();
            const methodName = typeName && site.getMethodName();
            equal(methodName, undefined);
            assert(location[0].includes('callsite-location-compatibility.test.mjs'));
        }
    } finally {
        Error.prepareStackTrace = previous;
    }
});

test('structured stacks expose the rest of the V8 CallSite API', () => {
    const previous = Error.prepareStackTrace;

    try {
        Error.prepareStackTrace = (_error, sites) => sites;

        function capture() {
            return new Error().stack[0];
        }
        const site = capture();

        // Stack formatters such as the one in Next.js's dev server call these on every frame.
        equal(site.isConstructor(), false);
        equal(site.isToplevel(), true);
        equal(site.isAsync(), false);
        equal(site.isPromiseAll(), false);
        equal(site.getPromiseIndex(), null);
        equal(site.getFunction(), undefined);
        equal(typeof site.getScriptHash(), 'string');
        for (const name of ['getEnclosingLineNumber', 'getEnclosingColumnNumber']) {
            const value = site[name]();
            assert(value === null || typeof value === 'number', name);
        }
    } finally {
        Error.prepareStackTrace = previous;
    }
});
