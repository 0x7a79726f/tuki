import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const schedule of [setTimeout, setInterval, setImmediate]) {
    for (const callback of [undefined, null, 'code', 42, {}]) {
        let threw = false;

        try {
            schedule(callback);
        } catch (error) {
            threw = true;

            assert(error instanceof TypeError);
        }

        assert(threw);
    }
}
await Promise.all(
    [NaN, Infinity, -Infinity, -10, 0, 0.5, 2147483648, '1', 1.9].map(
        (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
    ),
);

let threw = false;

try {
    setTimeout(() => {}, Symbol());
} catch (error) {
    threw = true;

    assert(error instanceof TypeError);
}

assert(threw);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
