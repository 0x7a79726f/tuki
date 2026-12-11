import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { read } from './nested/reader.mjs';
import shadowed from './shadowed.mjs';

equal(read(), 'nested');
equal(shadowed, 'local');
equal(require('./nested/value.cjs'), 'nested');
equal(typeof globalThis.require, 'undefined');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
