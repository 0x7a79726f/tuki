import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const namespace = await import('typed-commonjs/index.js');
const format = 'module.exports' in namespace ? 'commonjs' : 'esm';
assert(format === 'commonjs', format);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
