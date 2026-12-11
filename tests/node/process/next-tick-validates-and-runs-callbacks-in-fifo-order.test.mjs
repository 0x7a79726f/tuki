// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('next tick validates and runs callbacks in fifo order', async () => {
    const order = [];

    let invalid;

    try {
        process.nextTick(1);
    } catch (error) {
        invalid = error;
    }

    equal(invalid.code, 'ERR_INVALID_ARG_TYPE');
    equal(
        invalid.message,
        'The "callback" argument must be of type function. Received type number (1)',
    );

    process.nextTick(
        function (...values) {
            order.push(`first:${values.join('+')}:${this === undefined}`);
            process.nextTick(() => order.push('recursive'));
        },
        'a',
        'b',
    );
    process.nextTick(() => order.push('second'));
    Promise.resolve().then(() => order.push('promise'));

    let depth = 0;

    function recurse() {
        depth += 1;

        if (depth < 10000) {
            process.nextTick(recurse);
        }
    }

    process.nextTick(recurse);

    setTimeout(() => {
        equal(order.join(','), 'promise,first:a+b:true,second,recursive');
        equal(depth, 10000);
    }, 0);
});
