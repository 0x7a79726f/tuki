const mode = process.argv[2];

if (mode === 'exit-code') {
    process.exitCode = 7;
}

if (mode === 'exit') {
    try {
        process.exit(3);
    } catch {
        console.log('caught');
    } finally {
        console.log('finally');
    }
}

if (mode === 'async') {
    (async () => {
        try {
            await null;
            process.exit(4);
        } catch {
            console.log('caught');
        }
    })();
    setTimeout(() => console.log('timer'), 10);
}

if (mode === 'tick') {
    process.nextTick(() => process.exit(5));
    setTimeout(() => console.log('timer'), 0);
}

if (mode === 'throw') {
    process.exitCode = 9;
    throw new Error('boom');
}

if (mode === 'negative') {
    process.exit(-1);
}

if (mode === 'wide') {
    process.exit(256 + 12);
}

console.log(`end:${mode}`);
