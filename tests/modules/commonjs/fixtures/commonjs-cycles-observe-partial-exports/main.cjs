const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
const a = require('./a.cjs');

equal(a.seenByA, 'a:undefined');
equal(a.done, true);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
