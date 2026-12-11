import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
} from '../../harness/mod.mjs';

afterEach(() => console.log('cleanup-ran'));
afterEach(() => {
    throw new Error('cleanup');
});
test('failure', () => assert(false));
