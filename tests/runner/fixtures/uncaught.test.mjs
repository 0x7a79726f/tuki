import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
} from '../../harness/mod.mjs';

test('crash', () => {
    queueMicrotask(() => {
        throw new Error('uncaught');
    });
});
