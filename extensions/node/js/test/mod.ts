import { primordials } from 'tuki:core/primordials';
import {
    after,
    afterEach,
    before,
    beforeEach,
    getTestContext,
    registerAssertion,
    suite,
    test,
} from 'tuki:node-test/harness';
import { MockTracker } from 'tuki:node-test/mock';

const { ObjectAssign } = primordials;

const mock = new MockTracker();
const assert = { __proto__: null, register: registerAssertion };
const describe = suite;
const it = test;

ObjectAssign(test, {
    after,
    afterEach,
    assert,
    before,
    beforeEach,
    describe,
    getTestContext,
    it,
    mock,
    suite,
    test,
});

export {
    after,
    afterEach,
    assert,
    before,
    beforeEach,
    describe,
    getTestContext,
    it,
    mock,
    suite,
    test,
};

export default test;
