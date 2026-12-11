import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const OriginalError = Error;
const originalThen = Promise.prototype.then;

globalThis.Promise = null;
globalThis.TypeError = null;
originalThen.call = () => {
    throw new OriginalError('mutated call');
};
originalThen.bind = () => {
    throw new OriginalError('mutated bind');
};

let finished = false;

queueMicrotask(() => {
    finished = true;
});
setImmediate(() => {
    if (!finished) throw new OriginalError('microtask did not run');
});

let rejected = false;

try {
    queueMicrotask(null);
} catch {
    rejected = true;
}
if (!rejected) throw new OriginalError('validation lost');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
