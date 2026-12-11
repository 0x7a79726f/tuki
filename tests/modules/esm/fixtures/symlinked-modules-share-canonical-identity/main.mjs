import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import * as original from './original.js';
import * as alias from './alias.js';

equal(original, alias);
equal(original, await import('./alias.js'));
console.log('@@TUKI_SCENARIO_COMPLETE@@');
