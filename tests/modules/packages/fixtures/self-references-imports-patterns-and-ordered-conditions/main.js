import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import self from 'self/value';
import value from '#value';
import patterned from '#pattern/value';
import first from 'ordered';
import { Buffer } from '#buffer';

equal(self, 7);
equal(value, self);
equal(patterned, self);
equal(first, 'first');
equal(Buffer.from('ok').toString(), 'ok');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
