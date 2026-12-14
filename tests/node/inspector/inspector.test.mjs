import inspector, * as namespace from 'node:inspector';
import inspectorPromises from 'node:inspector/promises';
import { createRequire } from 'node:module';
import { test, assert, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

function errorOf(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected the callback to throw');
}

const exportNames = [
    'open',
    'close',
    'url',
    'waitForDebugger',
    'console',
    'Session',
    'Network',
    'NetworkResources',
    'DOMStorage',
];

test('node:inspector loads through every specifier and module system', () => {
    equal(require('inspector'), inspector);
    equal(require('node:inspector'), inspector);
    equal(require('inspector/promises'), inspectorPromises);
    equal(namespace.default, inspector);
    assertEquals(Object.keys(inspector), exportNames);
    assertEquals(Object.keys(inspectorPromises), exportNames);
    assert(inspectorPromises.Session !== inspector.Session);
    equal(inspectorPromises.url, inspector.url);
});

test('an inactive inspector reports no URL and rejects waiting', () => {
    equal(inspector.url(), undefined);
    equal(inspector.close(), undefined);

    const error = errorOf(() => inspector.waitForDebugger());
    equal(error.code, 'ERR_INSPECTOR_NOT_ACTIVE');
    equal(error.message, 'Inspector is not active');

    equal(typeof inspector.console.log, 'function');
    equal(inspector.console.log('only sent to an attached frontend'), undefined);
});

test('sessions require a connection before posting', async () => {
    const session = new inspector.Session();
    assert(typeof session.on === 'function');

    const error = errorOf(() => session.post('Runtime.enable'));
    equal(error.code, 'ERR_INSPECTOR_NOT_CONNECTED');
    equal(error.message, 'Session is not connected');
    equal(errorOf(() => session.post(1)).code, 'ERR_INVALID_ARG_TYPE');

    const promised = new inspectorPromises.Session();
    const rejection = await promised.post('Runtime.enable').catch((reason) => reason);
    equal(rejection.code, 'ERR_INSPECTOR_NOT_CONNECTED');
});
