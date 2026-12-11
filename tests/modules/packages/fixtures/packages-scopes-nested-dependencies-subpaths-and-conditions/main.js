import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { value } from 'basic';
import { scoped } from '@scope/pkg/feature';
import { nested } from 'outer';
import condition from 'conditions';

equal(value, 42);
equal(scoped, true);
equal(nested, 'inner');
equal(condition, 'import');
equal((await import('basic')).value, value);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
