import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { value, identity } from 'a';
import { identity as alias } from 'alias';
import { identity as path } from './node_modules/a/index.js';

equal(value, 123);
equal(identity, alias);
equal(identity, path);
equal((await import('a')).identity, identity);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
