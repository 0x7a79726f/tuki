import { getCallSites } from 'node:util';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function callSitesFromNamedFunction(count) {
    return getCallSites(count);
}

test('getCallSites describes the caller frames', () => {
    const sites = callSitesFromNamedFunction(2);

    equal(sites.length, 2);
    equal(Object.getPrototypeOf(sites[0]), null);
    equal(sites[0].functionName, 'callSitesFromNamedFunction');
    assert(sites[0].scriptName.endsWith('get-call-sites.test.mjs'), sites[0].scriptName);
    equal(typeof sites[0].scriptId, 'string');
    assert(Number.isInteger(sites[0].lineNumber) && sites[0].lineNumber > 0, 'line');
    equal(sites[0].columnNumber, sites[0].column);
    equal(getCallSites({ sourceMap: false }).length > 0, true);
});

test('getCallSites validates its arguments like Node', () => {
    assertThrows(() => getCallSites(0), { code: 'ERR_OUT_OF_RANGE' });
    assertThrows(() => getCallSites(201), { code: 'ERR_OUT_OF_RANGE' });
    assertThrows(() => getCallSites(3.5), {
        code: 'ERR_OUT_OF_RANGE',
        message: 'The value of "frameCount" is out of range. It must be an integer. Received 3.5',
    });
    assertThrows(() => getCallSites('1'), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => getCallSites([]), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => getCallSites(1, 1), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => getCallSites(1, { sourceMap: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
        message:
            'The "options.sourceMap" property must be of type boolean. Received type number (1)',
    });
});
