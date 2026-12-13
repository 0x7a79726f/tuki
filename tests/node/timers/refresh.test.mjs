import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';

test('refresh postpones an active timeout and retains the numeric ID', async () => {
    let fired = 0;
    const timer = setTimeout(() => fired++, 80);
    const id = Number(timer);
    await sleep(40);
    equal(timer.refresh(), timer);
    equal(Number(timer), id);
    await sleep(50);
    equal(fired, 0);
    await sleep(80);
    equal(fired, 1);
});

test('refresh from a timeout callback reuses the handle and arguments', async () => {
    let calls = 0;
    await new Promise((resolve) => {
        const timer = setTimeout(
            (value) => {
                equal(value, 42);
                if (++calls < 3) timer.refresh();
                else resolve();
            },
            1,
            42,
        );
    });
    equal(calls, 3);
});

test('refresh after firing preserves ref preference and clear disables refresh', async () => {
    let calls = 0;
    const timer = setTimeout(() => calls++, 1).unref();
    await sleep(25);
    equal(calls, 1);
    equal(timer.refresh(), timer);
    equal(timer.hasRef(), false);
    await sleep(25);
    equal(calls, 2);
    clearTimeout(timer);
    timer.refresh();
    await sleep(25);
    equal(calls, 2);
});

test('numeric cancellation and interval refresh', async () => {
    let calls = 0;
    const timer = setInterval(() => calls++, 80);
    const id = Number(timer);
    timer.refresh();
    equal(Number(timer), id);
    clearInterval(id);
    timer.refresh();
    await sleep(100);
    equal(calls, 0);
});

test('refresh preserves pending async context and captures a new context on reactivation', async () => {
    const storage = new AsyncLocalStorage();
    const contexts = [];
    const timer = storage.run('first', () =>
        setTimeout(() => contexts.push(storage.getStore()), 30),
    );
    storage.run('second', () => timer.refresh());
    await sleep(60);
    equal(contexts.join(','), 'first');
    storage.run('third', () => timer.refresh());
    await sleep(60);
    equal(contexts.join(','), 'first,third');
});
