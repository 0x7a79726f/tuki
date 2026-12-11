import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let ticks = 0;

await new Promise((resolve) => {
    const id = setInterval(() => {
        ticks++;
        queueMicrotask(() => {
            clearTimeout(id);
            resolve();
        });
    }, 1);
});
await new Promise((resolve) => setTimeout(resolve, 10));

equal(ticks, 1);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
