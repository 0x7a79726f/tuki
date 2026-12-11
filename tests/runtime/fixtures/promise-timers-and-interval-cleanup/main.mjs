import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import {
    setTimeout as delay,
    setImmediate as immediate,
    setInterval as interval,
    scheduler,
} from 'timers/promises';

equal(await delay(1, 42), 42);
equal(await immediate('ok'), 'ok');
equal(await scheduler.wait(1), undefined);
equal(await scheduler.yield(), undefined);

let count = 0;

for await (const value of interval(1, 'tick')) {
    equal(value, 'tick');
    if (++count === 3) break;
}

equal(count, 3);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
