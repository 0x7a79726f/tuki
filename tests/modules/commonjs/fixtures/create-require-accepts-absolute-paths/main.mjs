import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { createRequire } from 'node:module';

const requireFromBase = createRequire(process.cwd() + '/lib/base.cjs');

equal(requireFromBase('./value.cjs'), 'value');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
