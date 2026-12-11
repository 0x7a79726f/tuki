import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { fail } from './error.ts';

let stack;

try {
    fail();
} catch (error) {
    equal(error.message, 'mapped marker');
    stack = error.stack;
}

assert(stack.includes('at fail ('), stack);
assert(stack.includes('error.ts:6:15'), stack);
assert(stack.includes('main.js:'), stack);

let native;

try {
    JSON.parse('malformed');
} catch (error) {
    native = error.stack;
}

assert(native.includes('(native)'), native);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
