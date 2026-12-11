import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
} from '../../harness/mod.mjs';

test('skip', () => assert(false), { skip: 'not applicable' });
