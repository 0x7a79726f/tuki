import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { readFile } from 'node:fs';

function waitForMillisecondsToPass(milliseconds) {
    const start = Date.now();

    while (Date.now() - start <= milliseconds) {
        // Busy wait so the next timer is armed in a later millisecond.
    }
}

test('timers expose the loop time at which they were armed', async () => {
    const timer = setTimeout(() => {}, 5);

    equal(typeof timer._idleStart, 'number');
    assert(timer._idleStart >= 0, '_idleStart is not negative');
    clearTimeout(timer);

    const firstStart = await new Promise((resolve) => {
        let initialStart;
        let calls = 0;
        const interval = setInterval(() => {
            calls++;

            if (calls === 3) {
                clearInterval(interval);
                resolve(interval._idleStart > initialStart);
            }
        }, 2);

        initialStart = interval._idleStart;
    });

    assert(firstStart, 'an interval is rearmed with a later start');
});

test('timers sharing a start run in one timers phase, before their immediates', async () => {
    for (let round = 0; round < 10; round++) {
        const order = await new Promise((resolve) => {
            const order = [];
            const first = setTimeout(() => {
                order.push('first');
                setImmediate(() => {
                    order.push('immediate');
                    resolve(order);
                });
            });

            waitForMillisecondsToPass(2);

            const second = setTimeout(() => order.push('second'));

            // Next.js uses this to make a group of timers run together.
            second._idleStart = first._idleStart;
        });

        equal(order.join(','), 'first,second,immediate');
    }
});

test('immediates queued in an I/O callback run before a zero delay timeout', async () => {
    const order = await new Promise((resolve) => {
        readFile(new URL(import.meta.url), () => {
            const order = [];

            setTimeout(() => {
                order.push('timeout');
                resolve(order);
            }, 0);
            setImmediate(() => order.push('immediate'));
        });
    });

    equal(order.join(','), 'immediate,timeout');
});

test('immediates queued by an immediate wait for the next iteration', async () => {
    const order = await new Promise((resolve) => {
        const order = [];

        setImmediate(() => {
            order.push('first');
            setImmediate(() => {
                order.push('nested');
                resolve(order);
            });
        });
        setImmediate(() => order.push('second'));
    });

    equal(order.join(','), 'first,second,nested');
});
