import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
Promise.reject('sync').catch(() => {});

const inPromise = Promise.reject('promise');

Promise.resolve().then(() => inPromise.catch(() => {}));

const inMicrotask = Promise.reject('microtask');

queueMicrotask(() => queueMicrotask(() => inMicrotask.catch(() => {})));
await Promise.resolve();
setImmediate(() => {
    const promise = Promise.reject('callback');

    queueMicrotask(() => promise.catch(() => {}));
});
console.log('@@TUKI_SCENARIO_COMPLETE@@');
