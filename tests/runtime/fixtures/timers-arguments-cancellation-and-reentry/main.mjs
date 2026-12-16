import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const calls = [];
const cancelled = setImmediate(() => {
    throw new Error('stale immediate');
});

clearImmediate(cancelled);
clearImmediate(cancelled);

const timeout = setTimeout(() => {
    throw new Error('cancelled timeout');
}, 60000);

clearInterval(String(timeout));

const interval = setInterval(() => {
    throw new Error('cancelled interval');
}, 60000);

clearTimeout(interval);

for (const value of [undefined, null, NaN, -1, 0, 0xffffffff + 1, 1.5]) {
    clearTimeout(value);
    clearInterval(value);
    clearImmediate(value);
}
await new Promise((resolve) => {
    const handle = setTimeout(
        function (a, b) {
            equal(this, handle);
            equal(a, 'a');
            equal(b, 42);

            const id = setInterval(() => {
                calls.push('interval');
                clearInterval(id);
                setImmediate(resolve);
            }, 1);
        },
        1,
        'a',
        42,
    );
});

equal(calls.join(','), 'interval');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
