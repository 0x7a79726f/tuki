import { readFile, writeFile } from 'node:fs';

const order = [];
const invalid = [];

for (const value of [undefined, null, 0, 'code', {}]) {
    try {
        queueMicrotask(value);
        invalid.push('accepted');
    } catch (error) {
        invalid.push(error.name);
    }
}

for (const value of [undefined, null, 0, 'code', {}]) {
    for (const operation of [
        () => readFile('absent', value),
        () => writeFile('absent', 'data', value),
        () => setTimeout(value),
    ]) {
        try {
            operation();
            invalid.push('accepted');
        } catch (error) {
            invalid.push(error.name);
        }
    }
}
queueMicrotask(function () {
    order.push(`microtask:${this === undefined}:${arguments.length}`);
    queueMicrotask(() => order.push('nested'));
});
Promise.resolve().then(() => order.push('promise'));
queueMicrotask(() => order.push('second'));

const cancelled = setImmediate(() => order.push('cancelled'));

clearImmediate(cancelled);
setImmediate(() => {
    order.push('host');
    queueMicrotask(() => order.push('after host'));
});
setImmediate(() => console.log(JSON.stringify({ order, invalid })));
