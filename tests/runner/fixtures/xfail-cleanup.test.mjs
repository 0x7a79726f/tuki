import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
} from '../../harness/mod.mjs';

afterEach(() => {
    throw new Error('cleanup');
});
test('known', () => assert(false), { xfail: 'body only' });
