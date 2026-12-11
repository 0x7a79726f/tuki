import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const { value } = await import('./value.ts');

equal(value, 42);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
