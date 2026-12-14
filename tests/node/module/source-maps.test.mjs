import { createRequire, findSourceMap, getSourceMapsSupport } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

test('source map support is disabled by default', () => {
    const support = getSourceMapsSupport();

    equal(Object.getPrototypeOf(support), null);
    equal(support.enabled, false);
    equal(support.nodeModules, false);
    equal(support.generatedCode, false);
    assert(Object.isFrozen(support), 'support object is frozen');
    equal(getSourceMapsSupport(), support);
});

test('findSourceMap finds nothing while support is disabled', () => {
    const Module = require('node:module');

    equal(Module.findSourceMap, findSourceMap);
    equal(Module.getSourceMapsSupport, getSourceMapsSupport);
    equal(findSourceMap.length, 1);
    equal(findSourceMap(fileURLToPath(import.meta.url)), undefined);
    equal(findSourceMap(1), undefined);
});
