const { assertStrictEquals: equal } = require('../harness/scenario.mjs');

// Node compiles this file as CommonJS, where a top-level return ends the module.
equal(typeof module.exports, 'object');
console.log('@@TUKI_SCENARIO_COMPLETE@@');

return;
