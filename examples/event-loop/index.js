console.log('1. Start');

setTimeout(() => {
    console.log('4. Timer');

    Promise.resolve().then(() => {
        console.log('5. Timer microtask');
    });
}, 100);

Promise.resolve().then(() => {
    console.log('3. Microtask');
});

console.log('2. End');

await new Promise((resolve) => {
    setTimeout(resolve, 200);
});

console.log('6. Top-level await completed');

const cancelled = setTimeout(() => {
    console.log('This should never execute');
}, 10_000);

clearTimeout(cancelled);
