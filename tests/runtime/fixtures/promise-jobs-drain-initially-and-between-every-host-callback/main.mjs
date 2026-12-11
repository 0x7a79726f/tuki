import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const order = [];

Promise.resolve().then(() => {
    order.push('initial');
    setImmediate(() => order.push('nested host'));
});
setImmediate(() => {
    order.push('first');
    Promise.resolve().then(() => order.push('microtask'));
});
setImmediate(() => {
    equal(order.join(','), 'initial,first,microtask');
    order.push('second');
});
setImmediate(() =>
    Promise.resolve().then(() => {
        equal(order.join(','), 'initial,first,microtask,second');
    }),
);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
