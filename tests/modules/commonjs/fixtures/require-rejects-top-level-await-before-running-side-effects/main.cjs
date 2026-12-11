const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
let error;

try {
    require('./async.mjs');
} catch (caught) {
    error = caught;
}

equal(error.code, 'ERR_REQUIRE_ASYNC_MODULE');
equal(globalThis.dependencyRan, undefined);
equal(globalThis.asyncRan, undefined);

import('./async.mjs').then((namespace) => {
    equal(namespace.value, 'async');
    equal(globalThis.dependencyRan, true);
});
console.log('@@TUKI_SCENARIO_COMPLETE@@');
