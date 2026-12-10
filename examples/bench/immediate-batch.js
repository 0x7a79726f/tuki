const iterations = 100_000;
let completed = 0;

for (let i = 0; i < iterations; i++) {
    setImmediate(() => {
        if (++completed === iterations) {
            console.log('Done');
        }
    });
}
