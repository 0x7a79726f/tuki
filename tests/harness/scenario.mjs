import { assert as check, assertStrictEquals as equal } from './assert.mjs';
import { log } from './intrinsics.mjs';

let count = 0;

// Entrypoint scenarios cannot run inside test() without changing module semantics.
// Record successful assertion execution so a lost callback cannot silently pass.
function completed() {
    log('@@TUKI_ASSERT@@' + ++count);
}

export function assert(condition, message) {
    check(condition, message);
    completed();
}

export function assertStrictEquals(actual, expected, message) {
    equal(actual, expected, message);
    completed();
}
