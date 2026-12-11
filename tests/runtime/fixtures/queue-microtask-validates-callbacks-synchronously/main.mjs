import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const callback of [undefined, null, 0, 'code', {}, Symbol()]) {
    let threw = false;

    try {
        queueMicrotask(callback);
    } catch (error) {
        threw = true;

        assert(error instanceof TypeError);
    }

    assert(threw);
}

let called = false;

queueMicrotask(
    new Proxy(() => {
        called = true;
    }, {}),
);
await new Promise((resolve) => queueMicrotask(resolve));

assert(called);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
