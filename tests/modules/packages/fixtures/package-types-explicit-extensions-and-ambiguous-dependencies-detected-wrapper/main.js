import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const namespace = await import('detected-wrapper/index.js');
const format = 'module.exports' in namespace ? 'commonjs' : 'esm';
assert(format === 'esm', format);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
