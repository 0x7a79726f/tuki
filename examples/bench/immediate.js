const iterations = 100_000;
let count = 0;

function tick() {
    if (++count < iterations) {
        setImmediate(tick);
    }
}

setImmediate(tick);
