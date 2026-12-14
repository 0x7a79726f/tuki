import { markAsUncloneable, MessageChannel } from 'node:worker_threads';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function errorOf(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected the callback to throw');
}

test('markAsUncloneable makes structured cloning reject the object', () => {
    equal(markAsUncloneable.length, 1);
    equal(markAsUncloneable(1), undefined);
    equal(markAsUncloneable(null), undefined);
    equal(markAsUncloneable('text'), undefined);

    const marked = { value: 1 };
    equal(markAsUncloneable(marked), undefined);
    equal(Reflect.ownKeys(marked).length, 1);

    for (const value of [marked, { nested: marked }]) {
        const error = errorOf(() => structuredClone(value));
        assert(error instanceof DOMException);
        equal(error.name, 'DataCloneError');
    }

    const { port1, port2 } = new MessageChannel();
    try {
        equal(errorOf(() => port1.postMessage(marked)).name, 'DataCloneError');
    } finally {
        port1.close();
        port2.close();
    }

    equal(structuredClone({ value: 1 }).value, 1);
});
