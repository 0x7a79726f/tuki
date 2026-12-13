import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function functionNames(capture) {
    const formatter = Error.prepareStackTrace;

    Error.prepareStackTrace = (error, sites) => sites.map((site) => site.getFunctionName());

    try {
        return capture();
    } finally {
        Error.prepareStackTrace = formatter;
    }
}

test('Error.captureStackTrace omits frames up to the constructor option', () => {
    function capture() {
        const target = {};

        Error.captureStackTrace(target, capture);

        return target.stack;
    }

    function caller() {
        return capture();
    }

    const names = functionNames(caller);

    equal(names[0], 'caller');
});

test('Error.captureStackTrace keeps the calling frame without a constructor option', () => {
    function capture() {
        const target = {};

        Error.captureStackTrace(target);

        return target.stack;
    }

    function caller() {
        return capture();
    }

    const names = functionNames(caller);

    equal(names[0], 'capture');
    equal(names[1], 'caller');
});
