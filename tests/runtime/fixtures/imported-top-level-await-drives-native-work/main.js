import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { value } from './dependency.js';

equal(value, 42);
equal(await Promise.resolve(123), 123);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
