// Adapt Node's test helpers without changing the vendored assertions or exposing
// Node's internal modules to programs running in Tuki.
import url from 'node:url';
import querystring from 'node:querystring';
import { inspect } from 'node:util';
import {
    test,
    assert as truthy,
    assertStrictEquals as equal,
    assertEquals as deepEqual,
    AssertionError,
} from '../harness/mod.mjs';

function matchesError(error, expected) {
    if (expected instanceof RegExp) {
        truthy(expected.test(String(error)));
    } else if (typeof expected === 'function') {
        if (expected.prototype instanceof Error || expected === Error) {
            truthy(error instanceof expected);
        } else {
            equal(expected(error), true);
        }
    } else if (expected !== undefined) {
        for (const key of Reflect.ownKeys(expected)) {
            if (expected[key] instanceof RegExp) {
                truthy(expected[key].test(error[key]));
            } else {
                equal(error[key], expected[key], `Exception ${String(key)} differs`);
            }
        }
    }
}

const assert = Object.assign(truthy, {
    ok: truthy,
    strictEqual: equal,
    notStrictEqual(actual, expected, message) {
        truthy(!Object.is(actual, expected), message);
    },
    deepStrictEqual(actual, expected, message) {
        // Url is a record with a custom prototype. Preserve Node's prototype
        // check, then use the existing harness's record comparison.
        if (actual instanceof url.Url || expected instanceof url.Url) {
            equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected));
            deepEqual({ ...actual }, { ...expected }, message);
            return;
        }

        deepEqual(actual, expected, message);
    },
    throws(operation, expected, message) {
        try {
            operation();
        } catch (error) {
            matchesError(error, expected);
            return;
        }

        throw new AssertionError(message ?? 'Expected an exception');
    },
    doesNotThrow(operation) {
        operation();
    },
    match(value, pattern) {
        truthy(pattern.test(value), `Expected ${value} to match ${pattern}`);
    },
    fail(message) {
        throw new AssertionError(message);
    },
});

export function runUpstream({ name, source }) {
    const cases = [];
    const modules = {
        url,
        querystring,
        assert,
        util: { inspect },
        '../common': { isWindows: process.platform === 'win32', hasIntl: true },
        test: {
            test(name, options, operation) {
                if (typeof options === 'function') {
                    operation = options;
                    options = {};
                }

                cases.push({ name, options, operation });
            },
        },
    };
    const require = (specifier) => {
        const key = specifier.startsWith('node:') ? specifier.slice(5) : specifier;

        if (!Object.hasOwn(modules, key)) {
            throw new Error(`Unsupported upstream helper: ${specifier}`);
        }

        return modules[key];
    };
    let setupError;

    try {
        new Function('require', source)(require);
    } catch (error) {
        setupError = error;
    }

    test(`${name}: top-level assertions`, () => {
        if (setupError !== undefined) {
            throw setupError;
        }
    });

    for (const entry of cases) {
        test(`${name}: ${entry.name}`, entry.operation, {
            skip: entry.options?.skip
                ? 'Node test is specific to the other host platform'
                : undefined,
        });
    }
}
