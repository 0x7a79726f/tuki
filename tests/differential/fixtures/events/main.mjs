const mode = process.argv[2];

if (mode === 'listener-exception') {
    const target = new EventTarget();

    target.addEventListener('test', () => console.log('first'));
    target.addEventListener('test', () => {
        throw new Error('listener failure');
    });
    target.addEventListener('test', () => console.log('third'));

    console.log('dispatched', target.dispatchEvent(new Event('test')));
    setTimeout(() => console.log('timer after the exception'), 0);
}

if (mode === 'abort-exception') {
    const controller = new AbortController();

    controller.signal.addEventListener('abort', () => {
        throw new Error('abort listener failure');
    });
    controller.signal.addEventListener('abort', () => console.log('second listener'));
    controller.abort();
    console.log('aborted', controller.signal.aborted);
}

if (mode === 'unreferenced-timeout') {
    const signal = AbortSignal.timeout(60_000);
    const combined = AbortSignal.any([signal]);

    signal.onabort = () => console.log('timeout fired');
    combined.addEventListener('abort', () => console.log('combined fired'));
    console.log('end');
}

if (mode === 'timeout-with-other-work') {
    const signal = AbortSignal.timeout(5);

    signal.onabort = () => console.log('aborted', signal.reason.name);
    setTimeout(() => console.log('timer'), 100);
}
