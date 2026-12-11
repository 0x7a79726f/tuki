import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
new Promise(() => {});
Promise.resolve().then(() => setImmediate(() => {}));
console.log('@@TUKI_SCENARIO_COMPLETE@@');
