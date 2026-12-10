import {
    setInterval,
    clearInterval,
} from 'node:timers';

console.log('Start');

setImmediate(() => {
    console.log('Immediate');

    Promise.resolve().then(() => {
        console.log('Immediate microtask');
    });
});

Promise.resolve().then(() => {
    console.log('Microtask');
});

const cancelled = setImmediate(() => {
    console.log('Should never execute');
});

clearImmediate(cancelled);

let count = 0;

const timer = setInterval(() => {
    console.log('Interval', ++count);

    if (count === 3) {
        clearInterval(timer);
        console.log('Stopped');
    }
}, 100);

console.log('End');