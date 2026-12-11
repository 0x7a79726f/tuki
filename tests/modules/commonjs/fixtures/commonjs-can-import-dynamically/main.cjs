const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
import('./target.mjs').then((namespace) => {
    equal(namespace.value, 'dynamic');
});
console.log('@@TUKI_SCENARIO_COMPLETE@@');
