// Host phases are chained so the expected order does not depend on timer or thread
// pool races. Node does not order a zero timeout and an immediate deterministically.
exports.run = function run(readFile, filename) {
    const log = [];

    process.nextTick(() => log.push('tick1'));

    Promise.resolve().then(() => {
        log.push('promise1');
        process.nextTick(() => log.push('tick-from-promise'));
        Promise.resolve().then(() => log.push('promise-from-promise'));
    });

    queueMicrotask(() => log.push('microtask1'));

    process.nextTick(
        (first, second) => {
            log.push(`tick2:${first}:${second}`);
            process.nextTick(() => log.push('tick-nested'));
            Promise.resolve().then(() => log.push('promise-from-tick'));
        },
        'x',
        'y',
    );

    (async () => {
        log.push('async-start');
        await null;
        log.push('async-after-await');
        process.nextTick(() => log.push('tick-from-await'));
    })();

    setImmediate(() => {
        log.push('immediate');
        Promise.resolve().then(() => log.push('promise-from-immediate'));
        process.nextTick(() => log.push('tick-from-immediate'));

        setTimeout(onTimeout, 0);
    });

    function onTimeout() {
        log.push('timeout');
        Promise.resolve().then(() => log.push('promise-from-timeout'));
        process.nextTick(() => log.push('tick-from-timeout'));

        readFile(filename).then(onNativeCompletion);
    }

    function onNativeCompletion() {
        log.push('native');
        process.nextTick(() => log.push('tick-from-native'));
        Promise.resolve().then(() => log.push('promise-from-native'));

        setTimeout(() => console.log(JSON.stringify(log)), 1);
    }

    log.push('sync-end');
};
