import assert from 'node:assert';
import test, { getTestContext, it, mock, suite } from 'node:test';

const target = {
    value() {
        return 'real';
    },
};

test('plan counts assertions and subtests', (t) => {
    t.plan(3);
    t.assert.strictEqual(1, 1);
    t.assert.ok(true);
    t.test('counted subtest', () => {});
});

test('plan waits for late assertions', (t) => {
    t.plan(1, { wait: 1000 });
    setTimeout(() => t.assert.ok(true), 5);
});

test('waitFor polls until the condition passes', async (t) => {
    let ready = false;

    setTimeout(() => {
        ready = true;
    }, 5);

    const result = await t.waitFor(
        () => {
            assert.ok(ready);
            return 'done';
        },
        { interval: 1 },
    );

    assert.strictEqual(result, 'done');
});

test('context mocks restore when the test ends', (t) => {
    t.mock.method(target, 'value', () => 'mocked');
    assert.strictEqual(target.value(), 'mocked');
});

test('mocks from the previous test were restored', () => {
    assert.strictEqual(target.value(), 'real');
});

test('the module mock tracker is shared', () => {
    assert.strictEqual(test.mock, mock);
});

test('context metadata', async (t) => {
    assert.strictEqual(t.name, 'context metadata');
    assert.strictEqual(t.fullName, 'context metadata');
    assert.strictEqual(getTestContext(), t);
    assert.strictEqual(t.signal.aborted, false);

    await t.test('nested', (inner) => {
        assert.strictEqual(inner.fullName, 'context metadata > nested');
        assert.strictEqual(getTestContext(), inner);
    });
});

test('after hooks run after the test body', async (t) => {
    const order = [];

    await t.test('inner', (inner) => {
        inner.after(() => order.push('after'));
        order.push('body');
    });

    assert.deepStrictEqual(order, ['body', 'after']);
});

suite('suites', () => {
    it('run tests registered in the suite body', () => {});
    it.skip('skip tests');
    it.todo('mark todo tests');
});
