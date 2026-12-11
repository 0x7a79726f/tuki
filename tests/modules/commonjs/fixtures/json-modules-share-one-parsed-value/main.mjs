import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import data from './data.json' with { type: 'json' };

const required = require('./data.json');

assert(required === data, 'require and import share JSON');
equal(required.items.length, 3);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
