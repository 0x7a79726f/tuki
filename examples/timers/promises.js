import {
    setTimeout,
    setImmediate,
    setInterval,
    scheduler,
} from 'node:timers/promises';

console.log(await setTimeout(1000, 'Hello'));
console.log(await setImmediate('Immediate'));

let count = 0;

for await (const value of setInterval(500, 'Tick')) {
    console.log(value, ++count);

    if (count === 3) break;
}

await scheduler.wait(1000);
await scheduler.yield();

console.log('Done');