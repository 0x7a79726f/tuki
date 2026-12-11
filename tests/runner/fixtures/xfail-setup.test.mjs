import { test, beforeEach, afterEach, assert } from '../../harness/mod.mjs';

beforeEach(() => {
    throw new Error('setup failure');
});

afterEach(() => {
    console.log('cleanup-ran');
});

test(
    'expected body failure',
    () => {
        assert(false);
    },
    { xfail: 'Only the body is expected to fail' },
);
