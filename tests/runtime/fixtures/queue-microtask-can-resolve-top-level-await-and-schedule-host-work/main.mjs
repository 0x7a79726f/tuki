import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const value = await new Promise((resolve) =>
    queueMicrotask(() => {
        setImmediate(() => queueMicrotask(() => resolve(42)));
    }),
);

equal(value, 42);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
