const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
const first = require('./counter.cjs');
const second = require('././counter.cjs');

assert(first === second, 'cached exports are shared');
equal(globalThis.loads, 1);

delete require.cache[require.resolve('./counter.cjs')];

equal(require('./counter.cjs').loads, 2);

let error;

try {
    require('./flaky.cjs');
} catch (caught) {
    error = caught;
}

equal(error.message, 'first attempt fails');
assert(!(require.resolve('./flaky.cjs') in require.cache), 'failed module is evicted');
equal(require('./flaky.cjs'), 'loaded');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
