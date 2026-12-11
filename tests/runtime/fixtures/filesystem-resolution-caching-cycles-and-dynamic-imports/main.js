import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import * as relative from './nested/dep.js';
import * as normalized from './nested/../nested/dep.js';
import { result } from './a.js';

equal(relative, normalized);
equal(relative, await import(process.cwd() + '/nested/dep.js'));
equal(relative.value, 42);
equal(globalThis.loads, 1);
equal(result(), 30);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
