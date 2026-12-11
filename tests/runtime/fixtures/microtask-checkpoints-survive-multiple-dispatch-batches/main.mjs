import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let completed = 0;

for (let i = 0; i < 1025; i++) {
    setImmediate(() => {
        equal(completed, i);
        Promise.resolve().then(() => {
            completed++;
        });
    });
}
setImmediate(() => equal(completed, 1025));
console.log('@@TUKI_SCENARIO_COMPLETE@@');
