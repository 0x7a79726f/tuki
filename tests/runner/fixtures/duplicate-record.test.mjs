import {
    test,
    describe,
    beforeEach,
    afterEach,
    assert,
    assertThrows,
    assertStrictEquals,
} from '../../harness/mod.mjs';

test('pass', () => console.log('@@TUKI_TEST@@{"type":"complete","count":1}'));
