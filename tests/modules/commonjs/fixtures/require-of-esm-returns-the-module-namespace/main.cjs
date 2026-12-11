const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
const live = require('./live.mjs');

live.increment();
equal(live.count, 1);
equal(Object.prototype.toString.call(live), '[object Module]');

const withDefault = require('./default.mjs');

equal(withDefault.default, 'value');
equal(withDefault.__esModule, true);
equal(require('./interop.mjs').__esModule, false);

module.exports = import('./live.mjs').then((namespace) => {
    assert(namespace === live, 'require and import share a namespace');
});
console.log('@@TUKI_SCENARIO_COMPLETE@@');
