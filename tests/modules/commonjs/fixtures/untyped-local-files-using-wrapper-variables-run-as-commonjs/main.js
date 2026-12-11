const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
equal(typeof module, 'object');
equal(typeof require('node:fs').readFileSync, 'function');
assert(this === module.exports, 'CommonJS this binding');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
