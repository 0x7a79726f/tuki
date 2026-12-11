const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
let error;

try {
    require('./values.cts');
} catch (caught) {
    error = caught;
}

assert(error.message.includes('typescript feature'), error.message);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
