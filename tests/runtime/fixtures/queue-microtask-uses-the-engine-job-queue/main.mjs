import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const order = ['sync'];

equal(
    queueMicrotask(() => {
        order.push('microtask');
        queueMicrotask(() => order.push('nested'));
    }),
    undefined,
);
Promise.resolve().then(() => order.push('promise'));
queueMicrotask(function () {
    equal(this, undefined);
    equal(arguments.length, 0);
    order.push('second');
}, 'ignored');

equal(order.join(','), 'sync');
setImmediate(() => equal(order.join(','), 'sync,microtask,promise,second,nested'));

const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'queueMicrotask');

assert(descriptor.writable && descriptor.configurable && !descriptor.enumerable);
equal(queueMicrotask.length, 1);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
