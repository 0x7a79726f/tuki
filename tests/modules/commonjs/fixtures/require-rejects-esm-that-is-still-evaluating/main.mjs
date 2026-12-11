import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import code from './bridge.cjs';

equal(code, 'ERR_REQUIRE_CYCLE_MODULE');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
