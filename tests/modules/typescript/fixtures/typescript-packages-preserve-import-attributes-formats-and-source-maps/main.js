import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const common = await import('common');

equal(common.default.value, 1);
equal(common.value, 1);
equal(common['module.exports'], common.default);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
