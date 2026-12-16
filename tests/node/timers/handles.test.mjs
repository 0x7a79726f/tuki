import assert from 'node:assert/strict';
import timers from 'node:timers';
import { promisify } from 'node:util';
import {
    setTimeout as sleep,
    setInterval as interval,
    setImmediate as immediate,
    scheduler,
} from 'node:timers/promises';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('timer handles are callback receivers and track destruction', async () => {
    await new Promise((resolve) => {
        const timer = setTimeout(
            function (value) {
                equal(this, timer);
                equal(value, 42);
                resolve();
            },
            1,
            42,
        );
        equal(timer._destroyed, false);
    });
    const completed = setTimeout(() => {}, 1);
    await sleep(15);
    equal(completed._destroyed, true);
    await new Promise((resolve) => {
        const handle = setImmediate(function (value) {
            equal(this, handle);
            equal(value, 'immediate');
            resolve();
        }, 'immediate');
    });
    await new Promise((resolve) => {
        const handle = setInterval(function () {
            equal(this, handle);
            handle.close();
            equal(handle._destroyed, true);
            resolve();
        }, 1);
    });
});

test('timer disposal and callback validation', async () => {
    for (const schedule of [setTimeout, setInterval, setImmediate]) {
        assertThrows(() => schedule(null), { code: 'ERR_INVALID_ARG_TYPE' });
        const handle = schedule(() => {
            throw new Error('disposed timer fired');
        }, 1);
        handle[Symbol.dispose]();
        equal(handle._destroyed, true);
    }
    const timer = setInterval(() => {}, 1);
    const receiver = {};
    equal(timer.unref.call(receiver), receiver);
    timer.close();
    await sleep(10);
});

test('legacy timeout repetition can change after the callback', async () => {
    let count = 0;
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            if (++count === 1) timer._repeat = 1;
            else {
                clearInterval(timer);
                resolve();
            }
        }, 1);
    });
    equal(count, 2);
});

test('promise timer cancellation and scheduler validation', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const waiting = scheduler.wait(10000, { signal: controller.signal });
    controller.abort(reason);
    await assert.rejects(waiting, { name: 'AbortError', code: 'ABORT_ERR', cause: reason });
    await assert.rejects(immediate(undefined, { signal: controller.signal }), {
        code: 'ABORT_ERR',
    });
    const active = new AbortController();
    const ticks = interval(10000, undefined, { signal: active.signal });
    const pending = ticks.next();
    active.abort();
    await assert.rejects(pending, { code: 'ABORT_ERR' });
    assertThrows(() => scheduler.wait.call({}, 1), { code: 'ERR_INVALID_THIS' });
    assertThrows(() => scheduler.yield.call({}), { code: 'ERR_INVALID_THIS' });
    assertThrows(() => new scheduler.constructor(), { code: 'ERR_ILLEGAL_CONSTRUCTOR' });
    equal(promisify(timers.setTimeout), sleep);
    equal(promisify(timers.setImmediate), immediate);
});
